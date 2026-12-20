import { describe, expect } from "bun:test";

import { FoldResult } from "@ryot-io/plugin-backend-sdk/folds";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import type { FoldEvent, ProgressCompletion } from "./events";
import { absorbFoldValues, deriveHistory, type MediaFoldValue } from "./history";
import { applyHistoryChanges } from "./history.test-support";

const basis = { total: 120, unit: "minutes", property: "runtime" };

const event = (
	id: string,
	overrides: Partial<FoldEvent> & Pick<FoldEvent, "eventSchemaSlug">,
): FoldEvent => ({
	id,
	revision: 0,
	orderKey: id,
	entityId: "movie",
	sessionEntityId: null,
	entitySchemaSlug: "movie",
	occurredAt: "2026-01-01T12:00:00.000Z",
	properties: { consumptionBasis: basis },
	orderCreatedAt: "2026-01-01T12:00:00.000Z",
	...overrides,
});

type Subject = {
	readonly id: string;
	readonly terminal: boolean;
	readonly episodic: boolean;
	readonly entitySchemaSlug: string;
};

const movie: Subject = { id: "movie", terminal: false, episodic: false, entitySchemaSlug: "movie" };

type Folded = {
	readonly value: MediaFoldValue;
	readonly recorded: ReadonlyMap<string, ProgressCompletion>;
};

/**
 * Folds `events` after `prior`, with the completions its progress projections recorded, then folds
 * the changes that run wrote, which must change nothing.
 */
const fold = (
	events: ReadonlyArray<FoldEvent>,
	prior: Folded = { recorded: new Map(), value: { occurrences: [] } },
	subject: Subject = movie,
	inventory: ReadonlyArray<string> = [],
	renameId?: (id: string) => string,
) =>
	Effect.gen(function* () {
		const input = { subject, inventory: Effect.succeed(inventory) };
		const first = yield* deriveHistory({
			...input,
			events,
			previous: prior.value,
			recorded: prior.recorded,
			...(renameId ? { renameId } : {}),
		});
		yield* Schema.decodeEffect(FoldResult)({
			events: [],
			value: null,
			relationships: [],
			changes: first.changes,
		});
		const settled = applyHistoryChanges(events, first.changes, subject.entitySchemaSlug);
		const second = yield* deriveHistory({
			...input,
			events: settled,
			previous: first.value,
			recorded: first.records,
		});
		expect(second.changes).toEqual([]);
		return {
			events: settled,
			value: second.value,
			changes: first.changes,
			recorded: second.records,
		};
	});

const completions = (events: ReadonlyArray<FoldEvent>) =>
	events.filter(({ eventSchemaSlug }) => eventSchemaSlug === "complete");

const show: Subject = { id: "show", terminal: true, episodic: true, entitySchemaSlug: "show" };
const episode = (
	id: string,
	slug: "complete" | "progress",
	occurredAt: string,
	consumedOn?: ReadonlyArray<string>,
) =>
	event(`${slug}-${id}`, {
		occurredAt,
		entityId: id,
		eventSchemaSlug: slug,
		sessionEntityId: "show",
		orderCreatedAt: occurredAt,
		entitySchemaSlug: "show-episode",
		properties: {
			consumptionBasis: { unit: "minutes", property: "runtime" },
			...(slug === "progress" ? { progressPercent: 100 } : {}),
			...(consumedOn === undefined ? {} : { consumedOn }),
		},
	});

describe("media history fold", () => {
	it.effect(
		"completes a manga when a volume position reaches its volume total, never by chapters",
		() =>
			Effect.gen(function* () {
				const manga = { id: "manga", terminal: false, episodic: false, entitySchemaSlug: "manga" };
				const progress = (id: string, unit: "volumes" | "chapters", position: number) =>
					event(id, {
						entityId: "manga",
						entitySchemaSlug: "manga",
						eventSchemaSlug: "progress",
						properties: {
							position: { unit, position },
							consumptionBasis: { unit, property: unit, total: unit === "volumes" ? 12 : 120 },
						},
					});
				const partial = yield* fold([progress("vol-11", "volumes", 11)], undefined, manga);
				expect(completions(partial.events)).toEqual([]);
				const done = yield* fold([progress("vol-12", "volumes", 12)], undefined, manga);
				expect(completions(done.events)).toMatchObject([
					{ properties: { consumptionBasis: { total: 12, unit: "volumes" } } },
				]);
				const mismatched = yield* fold(
					[
						event("vol-as-chapters", {
							entityId: "manga",
							entitySchemaSlug: "manga",
							eventSchemaSlug: "progress",
							properties: {
								position: { position: 130, unit: "volumes" },
								consumptionBasis: { total: 120, unit: "chapters", property: "chapters" },
							},
						}),
					],
					undefined,
					manga,
				);
				expect(completions(mismatched.events)).toEqual([]);
			}),
		testTimeout,
	);
	it.effect(
		"updates, retracts, and recreates an automatic completion as its progress changes",
		() =>
			Effect.gen(function* () {
				const progress = event("progress-1", {
					eventSchemaSlug: "progress",
					properties: {
						progressPercent: 100,
						consumptionBasis: basis,
						consumedOn: ["Netflix", "Plex"],
					},
				});
				const first = yield* fold([progress]);
				expect(completions(first.events)).toMatchObject([
					{
						entityId: "movie",
						orderKey: "progress-1~complete",
						occurredAt: progress.occurredAt,
						properties: {
							consumptionBasis: basis,
							completionSilent: false,
							consumedOn: ["Netflix", "Plex"],
							completionKey: "progress:progress-1",
						},
					},
				]);
				const moved = { ...progress, revision: 1, occurredAt: "2026-01-02T12:00:00.000Z" };
				const second = yield* fold([moved, ...completions(first.events)], first);
				expect(second.changes.map(({ kind }) => kind)).toEqual(["update"]);
				expect(completions(second.events)).toMatchObject([
					{ occurredAt: "2026-01-02T12:00:00.000Z" },
				]);
				const lowered = {
					...moved,
					revision: 2,
					properties: { ...moved.properties, progressPercent: 50 },
				};
				const partial = yield* fold([lowered, ...completions(second.events)], second);
				expect(partial.changes.map(({ kind }) => kind)).toEqual(["delete"]);
				const full = yield* fold([{ ...moved, revision: 3 }], partial);
				expect(full.changes.map(({ kind }) => kind)).toEqual(["create"]);
			}),
		testTimeout,
	);

	it.effect(
		"copies the platform and time of progress onto its completion but never how much was finished",
		() =>
			Effect.gen(function* () {
				const progress = event("progress-1", {
					eventSchemaSlug: "progress",
					properties: {
						timeSpent: 600,
						progressPercent: 100,
						platform: "Steam Deck",
						consumptionBasis: basis,
						completionExtent: "completionist",
					},
				});
				const [completion] = completions((yield* fold([progress])).events);
				expect(completion?.properties).toMatchObject({ timeSpent: 600, platform: "Steam Deck" });
				expect(completion?.properties).not.toHaveProperty("completionExtent");
			}),
		testTimeout,
	);

	it.effect(
		"keeps a deleted automatic completion suppressed and an edited one explicit",
		() =>
			Effect.gen(function* () {
				const progress = event("progress-1", {
					eventSchemaSlug: "progress",
					properties: { progressPercent: 100, consumptionBasis: basis },
				});
				const completed = yield* fold([progress]);
				const [derived] = completions(completed.events);
				assert(derived);

				const deleted = yield* fold(
					completed.events.filter(({ id }) => id !== derived.id),
					completed,
				);
				expect(deleted.changes).toEqual([]);
				const moved = yield* fold(
					deleted.events.map((value) =>
						value.id === progress.id ? { ...value, occurredAt: "2026-01-03T12:00:00.000Z" } : value,
					),
					deleted,
				);
				expect(completions(moved.events)).toEqual([]);

				const edited = yield* fold(
					completed.events.map((value) =>
						value.id === derived.id
							? { ...value, properties: { ...value.properties, timeSpent: 123 } }
							: value,
					),
					completed,
				);
				expect(edited.changes).toMatchObject([
					{
						kind: "update",
						item: {
							eventId: derived.id,
							patch: { properties: { remove: ["completionKey", "completionSilent"] } },
						},
					},
				]);
				const reopened = yield* fold(
					edited.events.map((value) =>
						value.id === progress.id
							? { ...value, properties: { progressPercent: 50, consumptionBasis: basis } }
							: value,
					),
					edited,
				);
				expect(completions(reopened.events)).toMatchObject([
					{ id: derived.id, properties: { timeSpent: 123 } },
				]);
				expect(completions(reopened.events)[0]?.properties).not.toHaveProperty("completionKey");
			}),
		testTimeout,
	);

	it.effect(
		"keeps an edited completion explicit when its progress moves before the fold runs",
		() =>
			Effect.gen(function* () {
				const progress = event("progress-1", {
					eventSchemaSlug: "progress",
					properties: { progressPercent: 100, consumptionBasis: basis, timeSpent: 100 },
				});
				const completed = yield* fold([progress]);
				const [completion] = completions(completed.events);
				assert(completion);
				const moved = { ...progress, revision: 1, occurredAt: "2026-01-02T12:00:00.000Z" };
				const edited = {
					...completion,
					revision: 1,
					properties: { ...completion.properties, timeSpent: 123 },
				};
				const settled = yield* fold([moved, edited], completed);

				expect(completions(settled.events)).toEqual([
					{
						...edited,
						revision: 2,
						properties: { consumptionBasis: basis, timeSpent: 123 },
					},
				]);
			}),
		testTimeout,
	);

	it.effect(
		"keeps a deleted completion suppressed when progress falls before the fold and later returns to full",
		() =>
			Effect.gen(function* () {
				const progress = event("progress-1", {
					eventSchemaSlug: "progress",
					properties: { progressPercent: 100, consumptionBasis: basis },
				});
				const completed = yield* fold([progress]);
				const lowered = {
					...progress,
					revision: 1,
					properties: { ...progress.properties, progressPercent: 50 },
				};
				const partial = yield* fold([lowered], completed);
				const full = yield* fold([{ ...progress, revision: 2 }], partial);

				expect(full.changes).toEqual([]);
				expect(completions(full.events)).toEqual([]);
			}),
		testTimeout,
	);

	it.effect(
		"does not complete progress already followed by an explicit completion at the same time",
		() =>
			Effect.gen(function* () {
				const settled = yield* fold([
					event("progress-1", {
						eventSchemaSlug: "progress",
						properties: { progressPercent: 100, consumptionBasis: basis },
					}),
					event("complete-1", { eventSchemaSlug: "complete" }),
				]);
				expect(settled.changes).toEqual([]);
			}),
		testTimeout,
	);

	it.effect(
		"completes an ended show once its aired episodes are covered and keeps it as its inventory changes",
		() =>
			Effect.gen(function* () {
				const covered = yield* fold(
					[
						episode("episode-1", "complete", "2026-01-01T12:00:00.000Z"),
						episode("episode-2", "progress", "2026-01-02T12:00:00.000Z"),
					],
					undefined,
					show,
					["episode-1", "episode-2"],
				);
				expect(completions(covered.events)).toMatchObject([
					{ entityId: "episode-1" },
					{ entityId: "episode-2", orderKey: "progress-episode-2~complete" },
					{
						entityId: "show",
						sessionEntityId: "show",
						orderKey: "progress-episode-2~parent",
						occurredAt: "2026-01-02T12:00:00.000Z",
						properties: { consumptionBasis: { unit: "episodes" } },
					},
				]);

				const grown = yield* fold(covered.events, covered, show, [
					"episode-1",
					"episode-2",
					"episode-3",
				]);
				expect(grown.changes).toEqual([]);

				const moved = yield* fold(
					covered.events.map((value) =>
						value.id === "complete-episode-1"
							? { ...value, occurredAt: "2026-01-03T12:00:00.000Z" }
							: value,
					),
					covered,
					show,
					["episode-1", "episode-2", "episode-3"],
				);
				expect(completions(moved.events).find(({ entityId }) => entityId === "show")).toMatchObject(
					{ occurredAt: "2026-01-03T12:00:00.000Z" },
				);

				const removed = yield* fold(
					moved.events.filter(({ id }) => id !== "complete-episode-1"),
					moved,
					show,
					["episode-1", "episode-2", "episode-3"],
				);
				expect(completions(removed.events).map(({ entityId }) => entityId)).toEqual(["episode-2"]);
			}),
		testTimeout,
	);

	it.effect(
		"copies the ordered case-insensitive union of covered sources onto the parent completion",
		() =>
			Effect.gen(function* () {
				const covered = yield* fold(
					[
						episode("episode-1", "complete", "2026-01-01T12:00:00.000Z", ["Plex", "Netflix"]),
						episode("episode-2", "complete", "2026-01-02T12:00:00.000Z", ["netflix", "Kindle"]),
						episode("episode-3", "complete", "2026-01-03T12:00:00.000Z"),
					],
					undefined,
					show,
					["episode-1", "episode-2", "episode-3"],
				);
				expect(
					completions(covered.events).find(({ entityId }) => entityId === "show")?.properties[
						"consumedOn"
					],
				).toEqual(["Plex", "Netflix", "Kindle"]);
				const unsourced = yield* fold(
					[episode("episode-1", "complete", "2026-01-01T12:00:00.000Z")],
					undefined,
					show,
					["episode-1"],
				);
				expect(
					completions(unsourced.events).find(({ entityId }) => entityId === "show")?.properties,
				).not.toHaveProperty("consumedOn");
			}),
		testTimeout,
	);

	it.effect(
		"keeps an automatic completion merged in from another title",
		() =>
			Effect.gen(function* () {
				const settled = yield* fold([
					event("merged-completion", {
						eventSchemaSlug: "complete",
						properties: { consumptionBasis: basis, completionKey: "coverage:elsewhere" },
					}),
				]);
				expect(settled.changes).toEqual([]);
				expect(completions(settled.events)).toMatchObject([{ id: "merged-completion" }]);
			}),
		testTimeout,
	);

	it.effect(
		"completes a show only for a new completion or when it becomes terminal, not a smaller inventory",
		() =>
			Effect.gen(function* () {
				const first = episode("episode-1", "complete", "2026-01-01T12:00:00.000Z");
				const partial = yield* fold([first], undefined, show, ["episode-1", "episode-2"]);
				expect(partial.changes).toEqual([]);

				const shrunk = yield* fold(partial.events, partial, show, ["episode-1"]);
				expect(shrunk.changes).toEqual([]);

				const next = episode("episode-3", "complete", "2026-01-02T12:00:00.000Z");
				const logged = yield* fold([...shrunk.events, next], shrunk, show, [
					"episode-1",
					"episode-3",
				]);
				expect(completions(logged.events).map(({ entityId }) => entityId)).toContain("show");

				const airing = { ...show, terminal: false };
				const caughtUp = yield* fold([first], undefined, airing, ["episode-1"]);
				expect(caughtUp.changes).toEqual([]);
				const ended = yield* fold(caughtUp.events, caughtUp, show, ["episode-1"]);
				expect(completions(ended.events).map(({ entityId }) => entityId)).toContain("show");
			}),
		testTimeout,
	);

	it.effect(
		"completes a show again when its deleted closing episode is logged again before the deleted time",
		() =>
			Effect.gen(function* () {
				const inventory = ["episode-1", "episode-2"];
				const covered = yield* fold(
					[
						episode("episode-1", "complete", "2026-01-01T12:00:00.000Z"),
						episode("episode-2", "complete", "2026-01-05T12:00:00.000Z"),
					],
					undefined,
					show,
					inventory,
				);
				const deleted = yield* fold(
					covered.events.filter(({ id }) => id !== "complete-episode-2"),
					covered,
					show,
					inventory,
				);
				expect(completions(deleted.events).map(({ entityId }) => entityId)).toEqual(["episode-1"]);
				const relogged = yield* fold(
					[
						...deleted.events,
						{
							...episode("episode-2", "complete", "2026-01-03T12:00:00.000Z"),
							id: "relog-episode-2",
							orderKey: "relog-episode-2",
						},
					],
					deleted,
					show,
					inventory,
				);
				expect(
					completions(relogged.events).find(({ entityId }) => entityId === "show"),
				).toMatchObject({
					orderKey: "relog-episode-2~parent",
					occurredAt: "2026-01-03T12:00:00.000Z",
				});
			}),
		testTimeout,
	);

	it.effect(
		"moves an automatic completion to the episode its progress moves to",
		() =>
			Effect.gen(function* () {
				const airing = { ...show, terminal: false };
				const inventory = ["episode-1", "episode-2"];
				const watched = yield* fold(
					[episode("episode-1", "progress", "2026-01-01T12:00:00.000Z")],
					undefined,
					airing,
					inventory,
				);
				const moved = yield* fold(
					watched.events.map((value) =>
						value.id === "progress-episode-1"
							? { ...value, revision: 1, entityId: "episode-2" }
							: value,
					),
					watched,
					airing,
					inventory,
				);
				expect(moved.changes).toMatchObject([
					{ kind: "update", item: { patch: { entityId: "episode-2" } } },
				]);
				expect(completions(moved.events).map(({ entityId }) => entityId)).toEqual(["episode-2"]);
			}),
		testTimeout,
	);

	it.effect(
		"keeps a show completion at its new episode when counted episodes covered the cycle earlier",
		() =>
			Effect.gen(function* () {
				const inventory = ["episode-1", "episode-2", "episode-3"];
				const counted = yield* fold(
					[
						episode("episode-1", "complete", "2026-01-01T12:00:00.000Z"),
						episode("episode-2", "complete", "2026-01-02T12:00:00.000Z"),
						episode("episode-3", "complete", "2026-01-03T12:00:00.000Z"),
					],
					undefined,
					show,
					[...inventory, "episode-4"],
				);
				expect(counted.changes).toEqual([]);
				const rewatch = {
					...episode("episode-1", "complete", "2026-01-04T12:00:00.000Z"),
					id: "rewatch-episode-1",
					orderKey: "rewatch-episode-1",
				};
				const completed = yield* fold([...counted.events, rewatch], counted, show, inventory);
				expect(
					completions(completed.events).find(({ entityId }) => entityId === "show"),
				).toMatchObject({
					orderKey: "rewatch-episode-1~parent",
					occurredAt: "2026-01-04T12:00:00.000Z",
				});
			}),
		testTimeout,
	);

	it.effect(
		"keeps a show completion at its closing episode when a duplicate watch in its cycle is deleted",
		() =>
			Effect.gen(function* () {
				const inventory = ["episode-1", "episode-2", "episode-3"];
				const covered = yield* fold(
					[
						episode("episode-1", "complete", "2026-01-01T12:00:00.000Z"),
						episode("episode-2", "complete", "2026-01-02T12:00:00.000Z"),
						{
							...episode("episode-2", "complete", "2026-01-03T12:00:00.000Z"),
							id: "rewatch-episode-2",
							orderKey: "rewatch-episode-2",
						},
						episode("episode-3", "complete", "2026-01-04T12:00:00.000Z"),
					],
					undefined,
					show,
					inventory,
				);
				const parent = completions(covered.events).find(({ entityId }) => entityId === "show");
				assert(parent);
				const deduplicated = yield* fold(
					covered.events.filter(({ id }) => id !== "rewatch-episode-2"),
					covered,
					show,
					inventory,
				);
				expect(deduplicated.changes).toEqual([]);
				expect(
					deduplicated.value.occurrences.find(({ rule }) => rule === "coverage"),
				).toMatchObject({
					covered: 3,
					sourceEventId: "complete-episode-3",
					key: parent.properties["completionKey"],
				});
			}),
		testTimeout,
	);

	it.effect(
		"keeps an edited automatic completion in its source order when it closes a show's coverage",
		() =>
			Effect.gen(function* () {
				const inventory = ["episode-1", "episode-2"];
				const airing = yield* fold(
					[
						episode("episode-1", "complete", "2026-01-01T12:00:00.000Z"),
						episode("episode-2", "progress", "2026-01-02T12:00:00.000Z"),
					],
					undefined,
					{ ...show, terminal: false },
					inventory,
				);
				const ended = yield* fold(
					airing.events.map((value) =>
						value.entityId === "episode-2" && value.eventSchemaSlug === "complete"
							? { ...value, revision: 1, properties: { ...value.properties, timeSpent: 30 } }
							: value,
					),
					airing,
					show,
					inventory,
				);
				expect(
					completions(ended.events).flatMap(({ entityId, orderKey }) =>
						entityId === "episode-1" ? [] : [{ entityId, orderKey }],
					),
				).toEqual([
					{ entityId: "episode-2", orderKey: "progress-episode-2~complete" },
					{ entityId: "show", orderKey: "progress-episode-2~complete~parent" },
				]);
			}),
		testTimeout,
	);

	it.effect(
		"does not complete a show that is still airing",
		() =>
			Effect.gen(function* () {
				const settled = yield* fold(
					[episode("episode-1", "complete", "2026-01-01T12:00:00.000Z")],
					undefined,
					{ ...show, terminal: false },
					["episode-1"],
				);
				expect(settled.changes).toEqual([]);
			}),
		testTimeout,
	);
});

const moved = (events: ReadonlyArray<FoldEvent>) =>
	events.map((value) =>
		Object.assign({}, value, { entityId: "movie", revision: value.revision + 1 }),
	);

const merge = (from: Folded) =>
	absorbFoldValues({ occurrences: [] }, [{ value: from.value, ids: { merged: "movie" } }]);

describe("absorbFoldValues", () => {
	const position = {
		occurredAt: "2026-01-01T12:00:00.000Z",
		orderCreatedAt: "2026-01-01T12:00:00.000Z",
	};
	const suppressed: MediaFoldValue = {
		counted: { ...position, id: "old-event", orderKey: "old-event" },
		occurrences: [
			{
				written: null,
				silent: false,
				rule: "progress",
				status: "suppressed",
				key: "progress:old-event",
				sourceEventId: "old-event",
			},
			{
				covered: 2,
				written: null,
				silent: false,
				status: "active",
				rule: "coverage",
				key: "coverage:old-event",
				sourceEventId: "old-event",
			},
		],
	};
	const ids = { "old-event": "new-event" };

	it("rewrites the IDs an absorbed value holds and clears what it wrote", () => {
		const { renameId, value: absorbed } = absorbFoldValues({ occurrences: [] }, [
			{ ids, value: suppressed },
		]);
		expect(renameId("old-event")).toBe("new-event");
		expect(absorbed.counted).toEqual({ ...position, id: "new-event", orderKey: "new-event" });
		expect(absorbed.occurrences).toEqual([
			{
				written: null,
				silent: false,
				rule: "progress",
				status: "suppressed",
				key: "progress:new-event",
				sourceEventId: "new-event",
			},
			{
				covered: 2,
				written: null,
				silent: false,
				status: "active",
				rule: "coverage",
				key: "coverage:new-event",
				sourceEventId: "new-event",
			},
		]);
	});

	it("keeps the destination's own occurrence when both hold a key", () => {
		const own: MediaFoldValue = {
			occurrences: [
				{
					silent: true,
					written: null,
					rule: "progress",
					status: "overridden",
					key: "progress:new-event",
					sourceEventId: "new-event",
				},
			],
		};
		const { value: absorbed } = absorbFoldValues(own, [{ ids, value: suppressed }]);
		expect(absorbed.occurrences.find(({ key }) => key === "progress:new-event")?.status).toBe(
			"overridden",
		);
	});

	it.effect("does not complete a suppressed occurrence again after its source was restored", () =>
		Effect.gen(function* () {
			const restored = event("new-event", {
				eventSchemaSlug: "progress",
				properties: { progressPercent: 100, consumptionBasis: basis },
			});
			const { events, changes } = yield* fold([restored], {
				recorded: new Map(),
				value: absorbFoldValues({ occurrences: [] }, [{ ids, value: suppressed }]).value,
			});
			expect(changes).toEqual([]);
			expect(completions(events)).toEqual([]);
		}),
	);

	it.effect("rekeys an active restored completion through its retained source order", () =>
		Effect.gen(function* () {
			const restored = event("new-event", {
				orderKey: "old-event",
				eventSchemaSlug: "progress",
				properties: { progressPercent: 100, consumptionBasis: basis },
			});
			const completion = event("completion", {
				eventSchemaSlug: "complete",
				orderKey: "old-event~complete",
				properties: {
					consumptionBasis: basis,
					completionSilent: true,
					completionKey: "progress:old-event",
				},
			});
			const { changes, events } = yield* fold([restored, completion]);
			expect(changes.map(({ kind }) => kind)).toEqual(["update"]);
			expect(completions(events)).toMatchObject([
				{
					id: "completion",
					orderKey: "old-event~complete",
					properties: { completionKey: "progress:new-event", completionSilent: true },
				},
			]);
		}),
	);

	describe("a merge that moves a title's progress into another", () => {
		const merged = { ...movie, id: "merged" };
		const source = event("merged-progress", {
			entityId: "merged",
			entitySchemaSlug: "movie",
			eventSchemaSlug: "progress",
			properties: { progressPercent: 100, consumptionBasis: basis },
		});
		it.effect("keeps a completion its title suppressed deleted", () =>
			Effect.gen(function* () {
				const completed = yield* fold([source], undefined, merged);
				const deleted = yield* fold(
					completed.events.filter(({ eventSchemaSlug }) => eventSchemaSlug !== "complete"),
					completed,
					merged,
				);
				const { value, renameId } = merge(deleted);
				const into = yield* fold(
					moved(deleted.events),
					{ value, recorded: deleted.recorded },
					movie,
					[],
					renameId,
				);
				expect(completions(into.events)).toEqual([]);
				expect(into.value.occurrences).toMatchObject([
					{ status: "suppressed", sourceEventId: source.id },
				]);
			}),
		);

		it.effect("keeps a completion deleted before its title folded the deletion", () =>
			Effect.gen(function* () {
				const completed = yield* fold([source], undefined, merged);
				const { value, renameId } = merge(completed);
				const into = yield* fold(
					moved(completed.events.filter(({ eventSchemaSlug }) => eventSchemaSlug !== "complete")),
					{ value, recorded: completed.recorded },
					movie,
					[],
					renameId,
				);
				expect(completions(into.events)).toEqual([]);
			}),
		);

		it.effect("moves an automatic completion with its progress instead of making it explicit", () =>
			Effect.gen(function* () {
				const completed = yield* fold([source], undefined, merged);
				const { value, renameId } = merge(completed);
				const into = yield* fold(
					moved(completed.events),
					{ value, recorded: completed.recorded },
					movie,
					[],
					renameId,
				);
				expect(into.changes).toEqual([]);
				expect(completions(into.events)).toMatchObject([
					{ entityId: "movie", properties: { completionKey: `progress:${source.id}` } },
				]);
			}),
		);

		it.effect("completes progress moved alone, leaving its completion on the other title", () =>
			Effect.gen(function* () {
				const completed = yield* fold([source], undefined, merged);
				const arrived = yield* fold(
					moved([source]),
					{ value: { occurrences: [] }, recorded: completed.recorded },
					movie,
				);
				expect(completions(arrived.events)).toMatchObject([
					{ entityId: "movie", properties: { completionKey: `progress:${source.id}` } },
				]);
			}),
		);
	});
});
