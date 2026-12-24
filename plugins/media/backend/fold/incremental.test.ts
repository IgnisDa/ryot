import { describe, expect } from "bun:test";

import { type FoldEventChange, FoldResult } from "@ryot-io/plugin-backend-sdk/folds";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { type FoldEvent, type HistoryEvent, ProgressCompletion } from "./events";
import { compareHistory, type MediaFoldValue } from "./history";
import { applyHistoryChanges, imagesBetween } from "./history.test-support";
import { foldMediaHistory, type MediaHistoryReads, replayMediaHistory } from "./incremental";

type Subject = {
	readonly id: string;
	readonly terminal: boolean;
	readonly episodic: boolean;
	readonly entitySchemaSlug: string;
};

type Store = {
	readonly value: MediaFoldValue;
	readonly history: ReadonlyArray<FoldEvent>;
	readonly rollups: ReadonlyMap<string, unknown>;
	readonly contributions: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
};

const empty: Store = {
	history: [],
	rollups: new Map(),
	contributions: new Map(),
	value: { occurrences: [] },
};

const time = (value: string) => Date.parse(value);

const consumption = (event: FoldEvent) =>
	["dropped", "on_hold", "progress", "complete", "item-complete"].includes(event.eventSchemaSlug);

const reads = (
	subjectId: string,
	store: Pick<Store, "history" | "contributions">,
	inventory: ReadonlyArray<string>,
	counts: { rows: number },
): MediaHistoryReads<never, never> => {
	const { history } = store;
	const counted = (rows: ReadonlyArray<FoldEvent>) =>
		Effect.sync(() => {
			counts.rows += rows.length;
			return rows.map((event): HistoryEvent => {
				const completion = Schema.decodeUnknownOption(ProgressCompletion)(
					store.contributions.get(event.id)?.["completion"],
				);
				return { ...event, completion: completion._tag === "Some" ? completion.value : null };
			});
		});
	return {
		history: counted(history),
		inventory: Effect.succeed(inventory),
		runs: ({ runs, entityId }) =>
			counted(
				history.filter(
					(event) =>
						consumption(event) &&
						event.entityId === entityId &&
						runs.some((run) => run === event.properties["sourceRun"]),
				),
			),
		entity: ({ from, entityId }) =>
			counted(
				history.filter(
					(event) =>
						consumption(event) &&
						event.entityId === entityId &&
						(from === null || time(event.occurredAt) >= time(from)),
				),
			),
		since: ({ from, limit, excluded }) =>
			counted(
				history
					.filter(
						(event) =>
							consumption(event) &&
							!excluded.includes(event.id) &&
							time(event.occurredAt) >= time(from),
					)
					.slice(0, limit),
			),
		completions: ({ until, entityId }) =>
			counted(
				history.filter(
					(event) =>
						event.entityId === entityId &&
						event.eventSchemaSlug === "complete" &&
						typeof event.properties["sourceRun"] !== "string" &&
						time(event.occurredAt) <= time(until),
				),
			),
		latestEpisodeCompletion: ({ excluded }) =>
			counted(
				history
					.filter(
						(event) =>
							event.sessionEntityId === subjectId &&
							event.entityId !== subjectId &&
							event.eventSchemaSlug === "complete" &&
							!excluded.includes(event.id),
					)
					.sort(compareHistory)
					.slice(-1),
			).pipe(Effect.map(([latest]) => latest)),
		uncovered: ({ excluded }) =>
			Effect.sync(() => {
				const session = history.filter(
					(event) =>
						event.sessionEntityId === subjectId &&
						(event.eventSchemaSlug === "progress" || event.eventSchemaSlug === "complete"),
				);
				const restarts = session.filter(
					(event) => event.entityId === subjectId && event.eventSchemaSlug === "complete",
				);
				const latest = new Map<string, FoldEvent>();
				for (const event of session) {
					const prior = latest.get(event.entityId);
					if (
						event.entityId !== subjectId &&
						restarts.every((restart) => compareHistory(restart, event) < 0) &&
						(prior === undefined || compareHistory(event, prior) > 0)
					) {
						latest.set(event.entityId, event);
					}
				}
				return inventory.some(
					(id) => !excluded.includes(id) && latest.get(id)?.eventSchemaSlug !== "complete",
				);
			}),
	};
};

/**
 * One kernel settle: a run, its history changes applied, and the run they cause, which must change
 * nothing. A full settle replays the whole history.
 */
const settle = Effect.fnUntraced(function* (
	mode: "full" | "incremental",
	subject: Subject,
	inventory: ReadonlyArray<string>,
	store: Store,
	history: ReadonlyArray<FoldEvent>,
	counts: { rows: number },
) {
	let current = { ...store, history };
	let changes: ReadonlyArray<FoldEventChange> = yield* imagesBetween(store.history, history);
	for (let run = 0; run < 2; run += 1) {
		const input = {
			subject,
			previous: current.value,
			reads: reads(subject.id, current, inventory, counts),
		};
		const output =
			mode === "full"
				? yield* replayMediaHistory(input)
				: yield* foldMediaHistory({ ...input, changes });
		yield* Schema.decodeEffect(FoldResult)({
			value: null,
			relationships: [],
			changes: output.changes,
			events: output.contributions.map(({ eventId, properties }) => ({ eventId, properties })),
			rollups: Object.fromEntries(
				output.contributions.map(({ eventId, rollups }) => [eventId, rollups]),
			),
		});
		const contributions = new Map(mode === "full" ? [] : current.contributions);
		const rollups = new Map(mode === "full" ? [] : current.rollups);
		for (const change of changes) {
			if (mode === "incremental" && change.before && !change.after) {
				contributions.delete(change.before.id);
				rollups.delete(change.before.id);
			}
		}
		for (const { eventId, properties, rollups: rows } of output.contributions) {
			contributions.set(eventId, properties);
			rollups.set(eventId, rows);
		}
		const next = applyHistoryChanges(current.history, output.changes, subject.entitySchemaSlug);
		changes = yield* imagesBetween(current.history, next);
		current = { rollups, contributions, history: next, value: output.value };
		if (output.changes.length === 0) {
			return current;
		}
	}
	return yield* Effect.fail("Fold kept changing its own events");
});

const random = (seed: number) => {
	let state = seed;
	return (limit: number) => {
		state = (state * 1103515245 + 12345) % 2147483648;
		return Math.floor(state / 65536) % limit;
	};
};

type Generator = (next: (limit: number) => number, id: string, at: string) => FoldEvent;

const at = (next: (limit: number) => number, latest: null | string, append: boolean) => {
	const base = latest === null ? Date.UTC(2026, 0, 1) : time(latest);
	return new Date(
		append ? base + (1 + next(3)) * 3_600_000 : Date.UTC(2026, 0, 1) + next(40) * 3_600_000,
	).toISOString();
};

const base = (
	id: string,
	occurredAt: string,
	entity: Pick<FoldEvent, "entityId" | "sessionEntityId" | "entitySchemaSlug">,
) => ({ ...entity, id, occurredAt, revision: 0, orderKey: id, orderCreatedAt: occurredAt });

const movie: Generator = (next, id, occurredAt) => {
	const slug =
		(["progress", "progress", "progress", "complete", "dropped", "on_hold"] as const)[next(6)] ??
		"progress";
	const run: Record<string, string> = next(4) === 0 ? { sourceRun: `run-${next(2)}` } : {};
	return {
		...base(id, occurredAt, {
			entityId: "movie",
			sessionEntityId: null,
			entitySchemaSlug: "movie",
		}),
		eventSchemaSlug: slug,
		properties: {
			...run,
			consumptionBasis: { total: 120, unit: "minutes", property: "runtime" },
			...(slug === "progress" ? { progressPercent: [30, 60, 100, 100][next(4)] ?? 100 } : {}),
			...(next(3) === 0 ? { timeSpent: 10 * (1 + next(6)) } : {}),
		},
	};
};

const game: Generator = (next, id, occurredAt) => {
	const slug =
		(["progress", "progress", "progress", "complete", "dropped"] as const)[next(5)] ?? "progress";
	const platform = [undefined, "PC", "PlayStation 5"][next(3)];
	return {
		...base(id, occurredAt, {
			entityId: "game",
			sessionEntityId: null,
			entitySchemaSlug: "video-game",
		}),
		eventSchemaSlug: slug,
		properties: {
			...(next(6) === 0 ? { sourceRun: "import" } : {}),
			...(platform === undefined ? {} : { platform }),
			consumptionBasis: { unit: "minutes" },
			...(slug === "progress" ? { progressPercent: [30, 60, 100][next(3)] ?? 100 } : {}),
			...(next(2) === 0 ? { timeSpent: 60 * (1 + next(10)) } : {}),
		},
	};
};

const anime: Generator = (next, id, occurredAt) => {
	const slug = (["progress", "progress", "complete"] as const)[next(3)] ?? "progress";
	return {
		...base(id, occurredAt, {
			entityId: "anime",
			sessionEntityId: null,
			entitySchemaSlug: "anime",
		}),
		eventSchemaSlug: slug,
		properties: {
			...(next(5) === 0 ? { sourceRun: "import" } : {}),
			consumptionBasis: { total: 12, unit: "episodes", property: "episodes" },
			...(slug === "progress"
				? { position: { unit: "episodes", position: [4, 8, 12][next(3)] ?? 12 } }
				: {}),
		},
	};
};

const episodic =
	(parent: string, episodes: ReadonlyArray<string>): Generator =>
	(next, id, occurredAt) => {
		const own = next(6) === 0;
		const slug = own
			? "complete"
			: ((["complete", "complete", "progress"] as const)[next(3)] ?? "complete");
		return {
			...base(
				id,
				occurredAt,
				own
					? { entityId: parent, sessionEntityId: null, entitySchemaSlug: parent }
					: {
							sessionEntityId: parent,
							entitySchemaSlug: `${parent}-episode`,
							entityId: episodes[next(episodes.length)] ?? parent,
						},
			),
			eventSchemaSlug: slug,
			properties: {
				consumptionBasis: { unit: "minutes", property: "runtime" },
				...(slug === "progress" ? { progressPercent: [50, 100][next(2)] ?? 100 } : {}),
				...(next(4) === 0 ? { consumedOn: [["Netflix"], ["Plex"]][next(2)] ?? [] } : {}),
			},
		};
	};

const showEpisodes = ["e1", "e2", "e3"];

const completions = (history: ReadonlyArray<FoldEvent>) =>
	history.filter(({ eventSchemaSlug }) => eventSchemaSlug === "complete");

const movieProgress = (id: string, occurredAt: string) => ({
	...base(id, occurredAt, { entityId: "movie", sessionEntityId: null, entitySchemaSlug: "movie" }),
	eventSchemaSlug: "progress",
	properties: {
		progressPercent: 100,
		consumptionBasis: { total: 120, unit: "minutes", property: "runtime" },
	},
});

/** A 32-character ID, as the kernel generates them, so value sizes match stored ones. */
const storedId = (prefix: string, index: number) =>
	`${prefix}-${String(index).padStart(5, "0")}`.padEnd(32, "0");

const episodeCompletion = (index: number) => {
	const occurredAt = new Date(Date.UTC(2020, 0, 1) + index * 86_400_000).toISOString();
	return {
		...base(storedId("event", index), occurredAt, {
			sessionEntityId: "show",
			entitySchemaSlug: "show-episode",
			entityId: storedId("episode", index),
		}),
		eventSchemaSlug: "complete",
		properties: {
			consumedOn: ["Netflix"],
			calendarDate: occurredAt.slice(0, 10),
			consumptionBasis: { total: 45, unit: "minutes", property: "runtime" },
		},
	};
};

const episodeProgress = (index: number) => {
	const watched = episodeCompletion(index);
	return {
		...watched,
		eventSchemaSlug: "progress",
		properties: { ...watched.properties, timeSpent: 45, progressPercent: 100 },
	};
};

const compare = Effect.fnUntraced(function* (input: {
	readonly seed: number;
	readonly steps: number;
	readonly subject: Subject;
	readonly generate: Generator;
	readonly inventory?: ReadonlyArray<string>;
}) {
	const next = random(input.seed);
	const inventory = input.inventory ?? [];
	let full = yield* settle("full", input.subject, inventory, empty, [], { rows: 0 });
	let incremental = full;
	for (let index = 0; index < input.steps; index += 1) {
		const history = full.history;
		const latest = history.reduce<null | string>(
			(last, event) =>
				last === null || time(event.occurredAt) > time(last) ? event.occurredAt : last,
			null,
		);
		const target = history[next(Math.max(history.length, 1))];
		const operation = target === undefined ? 0 : next(6);
		const id = `event-${input.seed}-${String(index).padStart(3, "0")}`;
		let changed: ReadonlyArray<FoldEvent>;
		if (operation <= 1 || target === undefined) {
			changed = [...history, input.generate(next, id, at(next, latest, operation === 0))];
		} else if (operation === 2) {
			changed = history.filter((event) => event.id !== target.id);
		} else if (operation === 3 && typeof target.properties["completionKey"] === "string") {
			changed = history.map((event) =>
				event.id === target.id
					? {
							...event,
							revision: event.revision + 1,
							properties: { ...event.properties, dateUnknown: true },
						}
					: event,
			);
		} else {
			const replaced = {
				...input.generate(next, target.id, at(next, latest, false)),
				revision: target.revision + 1,
			};
			changed = history.map((event) => (event.id === target.id ? replaced : event));
		}
		const replayed = yield* foldMediaHistory({
			changes: null,
			previous: full.value,
			subject: input.subject,
			reads: reads(input.subject.id, full, inventory, { rows: 0 }),
		});
		expect(replayed.changes).toEqual([]);
		expect(replayed.value).toEqual(full.value);
		full = yield* settle("full", input.subject, inventory, full, changed, { rows: 0 });
		incremental = yield* settle("incremental", input.subject, inventory, incremental, changed, {
			rows: 0,
		});
		expect(incremental.history).toEqual(full.history);
		expect(incremental.value).toEqual(full.value);
		expect(incremental.contributions).toEqual(full.contributions);
		expect(incremental.rollups).toEqual(full.rollups);
		expect([...full.rollups.keys()]).toEqual([...full.contributions.keys()]);
	}
});

const seeds = Array.from({ length: 40 }, (_, index) => index + 1);

const bytes = (value: MediaFoldValue) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

describe("incremental media history", () => {
	it.effect.each([
		{
			kind: "a movie",
			generate: movie,
			subject: { id: "movie", terminal: false, episodic: false, entitySchemaSlug: "movie" },
		},
		{
			generate: game,
			kind: "a game's concurrent playthroughs",
			subject: { id: "game", terminal: false, episodic: false, entitySchemaSlug: "video-game" },
		},
		{
			generate: anime,
			kind: "a positional title whose explicit completions block earlier progress",
			subject: { id: "anime", terminal: false, episodic: false, entitySchemaSlug: "anime" },
		},
		{
			inventory: showEpisodes,
			kind: "a show's episodes and coverage",
			generate: episodic("show", showEpisodes),
			subject: { id: "show", terminal: true, episodic: true, entitySchemaSlug: "show" },
		},
		{
			inventory: showEpisodes,
			kind: "an ongoing show's episodes",
			generate: episodic("show", showEpisodes),
			subject: { id: "show", episodic: true, terminal: false, entitySchemaSlug: "show" },
		},
	])(
		"settles and matches a full replay of $kind over random appends, past edits, deletes and overrides",
		(input) =>
			Effect.forEach(seeds, (seed) => compare({ ...input, seed, steps: 60 }), { discard: true }),
		testTimeout,
	);

	it.effect(
		"stores no carry for a thousand show episodes and matches full replay after a bounded append",
		() =>
			Effect.gen(function* () {
				const subject = { id: "show", episodic: true, terminal: false, entitySchemaSlug: "show" };
				const inventory = Array.from({ length: 1001 }, (_, index) => storedId("episode", index));
				const history = Array.from({ length: 1000 }, (_, index) => episodeCompletion(index));
				const stored = yield* settle("full", subject, inventory, empty, history, { rows: 0 });
				const last = episodeCompletion(history.length - 1);
				expect(stored.value).toEqual({
					occurrences: [],
					terminal: false,
					counted: {
						id: last.id,
						orderKey: last.orderKey,
						occurredAt: last.occurredAt,
						orderCreatedAt: last.orderCreatedAt,
					},
				});
				const appended = [...history, episodeCompletion(history.length)];
				const counts = { rows: 0 };
				const incremental = yield* settle(
					"incremental",
					subject,
					inventory,
					stored,
					appended,
					counts,
				);
				const full = yield* settle("full", subject, inventory, stored, appended, { rows: 0 });
				expect(counts.rows).toBeLessThan(50);
				expect(incremental.value).toEqual(full.value);
				expect(incremental.contributions).toEqual(full.contributions);
				expect(incremental.rollups).toEqual(full.rollups);
			}),
		testTimeout,
	);

	it.effect(
		"deletes a long show's episodes with bounded reads, and replays a deletion inside a completed cycle",
		() =>
			Effect.gen(function* () {
				const subject = { id: "show", episodic: true, terminal: true, entitySchemaSlug: "show" };
				const inventory = Array.from({ length: 300 }, (_, index) => storedId("episode", index));
				const watched = Array.from({ length: 300 }, (_, index) => episodeCompletion(index));
				const completed = yield* settle("full", subject, inventory, empty, watched, { rows: 0 });
				const rewatched = [300, 301, 302, 303].map((day) =>
					Object.assign(day === 302 ? episodeProgress(day) : episodeCompletion(day), {
						entityId: storedId("episode", day - 300),
					}),
				);
				let full = yield* settle(
					"full",
					subject,
					inventory,
					completed,
					[...completed.history, ...rewatched],
					{ rows: 0 },
				);
				let incremental = full;
				const remove = Effect.fnUntraced(function* (index: number) {
					const history = full.history.filter(({ id }) => id !== storedId("event", index));
					const counts = { rows: 0 };
					incremental = yield* settle(
						"incremental",
						subject,
						inventory,
						incremental,
						history,
						counts,
					);
					full = yield* settle("full", subject, inventory, full, history, { rows: 0 });
					expect(incremental).toEqual(full);
					return counts.rows;
				});
				expect(yield* remove(303)).toBeLessThan(20);
				expect(full.value.counted?.id).toBe(storedId("event", 302));
				expect(yield* remove(302)).toBeLessThan(20);
				expect(full.value.counted?.id).toBe(storedId("event", 301));
				expect(yield* remove(300)).toBeLessThan(20);
				expect(full.value.occurrences).toMatchObject([{ status: "active", rule: "coverage" }]);
				expect(yield* remove(150)).toBeGreaterThan(300);
				expect(full.value.occurrences).toMatchObject([{ status: "inactive" }]);
			}),
		testTimeout,
	);

	it.effect(
		"keeps no state for the completions a show's episode progress derives, so its value stays under 512 bytes as they grow",
		() =>
			Effect.gen(function* () {
				const subject = { id: "show", episodic: true, terminal: false, entitySchemaSlug: "show" };
				const inventory = Array.from({ length: 460 }, (_, index) => storedId("episode", index));
				const history = Array.from({ length: 450 }, (_, index) => episodeProgress(index));
				let store = yield* settle("full", subject, inventory, empty, history, { rows: 0 });
				expect(
					store.history.filter(({ eventSchemaSlug }) => eventSchemaSlug === "complete"),
				).toHaveLength(450);
				expect(bytes(store.value)).toBeLessThan(512);
				for (let index = 450; index < 460; index += 1) {
					store = yield* settle(
						"incremental",
						subject,
						inventory,
						store,
						[...store.history, episodeProgress(index)],
						{ rows: 0 },
					);
				}
				expect(
					store.history.filter(({ eventSchemaSlug }) => eventSchemaSlug === "complete"),
				).toHaveLength(460);
				expect(bytes(store.value)).toBeLessThan(512);
			}),
		testTimeout,
	);

	it.effect(
		"replays a terminal show's append that covers its last required episode, and folds one that leaves an episode uncovered without replaying",
		() =>
			Effect.gen(function* () {
				const subject = { id: "show", episodic: true, terminal: true, entitySchemaSlug: "show" };
				const inventory = Array.from({ length: 10 }, (_, index) => storedId("episode", index));
				const history = Array.from({ length: 8 }, (_, index) => episodeCompletion(index));
				const stored = yield* settle("full", subject, inventory, empty, history, { rows: 0 });
				const steps = [
					[...history, episodeCompletion(8)],
					[...history, episodeCompletion(8), episodeCompletion(9)],
				];
				let incremental = stored;
				let full = stored;
				const rowsRead: Array<number> = [];
				for (const step of steps) {
					const counts = { rows: 0 };
					incremental = yield* settle("incremental", subject, inventory, incremental, step, counts);
					full = yield* settle("full", subject, inventory, full, step, { rows: 0 });
					rowsRead.push(counts.rows);
					expect(incremental.value).toEqual(full.value);
					expect(incremental.history).toEqual(full.history);
				}
				expect(rowsRead[0]).toBeLessThan(history.length);
				expect(rowsRead[1]).toBeGreaterThanOrEqual(steps[1]?.length ?? 0);
				expect(
					incremental.value.occurrences.filter(({ rule }) => rule === "coverage"),
				).toMatchObject([{ covered: 10, sourceEventId: storedId("event", 9) }]);
			}),
		testTimeout,
	);

	it.effect(
		"replays an append that touches no episode once the show newly became terminal, completing its covered cycle",
		() =>
			Effect.gen(function* () {
				const ongoing = { id: "show", episodic: true, terminal: false, entitySchemaSlug: "show" };
				const inventory = Array.from({ length: 3 }, (_, index) => storedId("episode", index));
				const history = Array.from({ length: 3 }, (_, index) => episodeCompletion(index));
				const stored = yield* settle("full", ongoing, inventory, empty, history, { rows: 0 });
				expect(stored.value).toMatchObject({ terminal: false, occurrences: [] });
				const ended = { ...ongoing, terminal: true };
				const dropped = {
					...base(storedId("dropped", 0), "2021-01-01T00:00:00.000Z", {
						entityId: "show",
						sessionEntityId: null,
						entitySchemaSlug: "show",
					}),
					eventSchemaSlug: "dropped",
					properties: { consumptionBasis: { unit: "episodes" } },
				};
				const appended = [...history, dropped];
				const incremental = yield* settle("incremental", ended, inventory, stored, appended, {
					rows: 0,
				});
				const full = yield* settle("full", ended, inventory, stored, appended, { rows: 0 });
				expect(incremental.history).toEqual(full.history);
				expect(incremental.value).toEqual(full.value);
				expect(full.value.occurrences).toMatchObject([{ covered: 3, rule: "coverage" }]);
			}),
		testTimeout,
	);

	it.effect(
		"folds an append to a show whose completion was deleted without replaying, and replays one while a lapsed completion's closing episode is in the open cycle, restoring it",
		() =>
			Effect.gen(function* () {
				const subject = { id: "show", episodic: true, terminal: true, entitySchemaSlug: "show" };
				const inventory = (length: number) =>
					Array.from({ length }, (_, index) => storedId("episode", index));
				const covered = yield* settle(
					"full",
					subject,
					inventory(10),
					empty,
					Array.from({ length: 10 }, (_, index) => episodeCompletion(index)),
					{ rows: 0 },
				);
				const parent = covered.history.find(({ entityId }) => entityId === subject.id);
				const rewatch = (index: number, day: number) => {
					const occurredAt = new Date(Date.UTC(2021, 0, day)).toISOString();
					const id = storedId(`rewatch-${day}`, index);
					return {
						...episodeCompletion(index),
						id,
						occurredAt,
						orderKey: id,
						orderCreatedAt: occurredAt,
					};
				};
				const run = Effect.fnUntraced(function* (store: Store, history: ReadonlyArray<FoldEvent>) {
					const counts = { rows: 0 };
					const aired = inventory(11);
					const incremental = yield* settle("incremental", subject, aired, store, history, counts);
					const full = yield* settle("full", subject, aired, store, history, { rows: 0 });
					expect(incremental.value).toEqual(full.value);
					expect(incremental.history).toEqual(full.history);
					return { counts, incremental };
				});

				const suppressed = yield* run(
					covered,
					covered.history.filter(({ id }) => id !== parent?.id),
				);
				const appended = [...suppressed.incremental.history, rewatch(0, 1)];
				const quiet = yield* run(suppressed.incremental, appended);
				expect(quiet.counts.rows).toBeLessThan(appended.length);
				expect(quiet.incremental.value.occurrences).toMatchObject([{ status: "suppressed" }]);

				const lapsed = yield* run(
					covered,
					covered.history.filter(({ id }) => id !== storedId("event", 1)),
				);
				expect(lapsed.incremental.value).toMatchObject({ waiting: true });
				const restored = yield* run(lapsed.incremental, [
					...lapsed.incremental.history,
					rewatch(1, 2),
				]);
				expect(restored.counts.rows).toBeGreaterThanOrEqual(lapsed.incremental.history.length);
				expect(
					restored.incremental.history.filter(({ entityId }) => entityId === subject.id),
				).toMatchObject([
					{
						orderKey: `${storedId("rewatch-2", 1)}~parent`,
						properties: { completionKey: parent?.properties["completionKey"] },
					},
				]);
				expect(restored.incremental.value).not.toHaveProperty("waiting");
			}),
		testTimeout,
	);

	it.effect(
		"keeps a deleted completion deleted and makes an edited one explicit through a replay that never saw the change",
		() =>
			Effect.gen(function* () {
				const subject = {
					id: "movie",
					terminal: false,
					episodic: false,
					entitySchemaSlug: "movie",
				};
				const progress = movieProgress(storedId("progress", 0), "2026-01-01T12:00:00.000Z");
				const completed = yield* settle("full", subject, [], empty, [progress], { rows: 0 });
				const [completion] = completions(completed.history);
				assert(completion);
				expect(completed.contributions.get(progress.id)).toMatchObject({
					completion: { revision: 0, silent: false, subject: "movie" },
				});

				const deleted = yield* settle(
					"full",
					subject,
					[],
					completed,
					completed.history.filter(({ id }) => id !== completion.id),
					{ rows: 0 },
				);
				expect(deleted.history).toEqual([progress]);
				expect(deleted.value.occurrences).toMatchObject([
					{ status: "suppressed", sourceEventId: progress.id },
				]);
				expect(deleted.contributions.get(progress.id)).not.toHaveProperty("completion");
				const corrected = yield* settle(
					"full",
					subject,
					[],
					deleted,
					[{ ...progress, revision: 1, occurredAt: "2026-01-02T12:00:00.000Z" }],
					{ rows: 0 },
				);
				expect(completions(corrected.history)).toEqual([]);

				const edit = {
					...completion,
					revision: 1,
					properties: { ...completion.properties, timeSpent: 90 },
				};
				const edited = yield* settle(
					"full",
					subject,
					[],
					completed,
					completed.history.map((event) => (event.id === edit.id ? edit : event)),
					{ rows: 0 },
				);
				const explicit = completions(edited.history);
				expect(explicit).toMatchObject([{ id: completion.id, properties: { timeSpent: 90 } }]);
				expect(explicit[0]?.properties).not.toHaveProperty("completionKey");
				expect(edited.value.occurrences).toMatchObject([
					{ status: "overridden", sourceEventId: progress.id },
				]);
				expect(edited.contributions.get(progress.id)).not.toHaveProperty("completion");
			}),
		testTimeout,
	);

	it.effect(
		"keeps an episode completion deleted while its show became terminal, which replays the show",
		() =>
			Effect.gen(function* () {
				const ongoing = { id: "show", episodic: true, terminal: false, entitySchemaSlug: "show" };
				const inventory = Array.from({ length: 3 }, (_, index) => storedId("episode", index));
				const history = Array.from({ length: 2 }, (_, index) => episodeProgress(index));
				const watched = yield* settle("full", ongoing, inventory, empty, history, { rows: 0 });
				const [completion] = completions(watched.history);
				assert(completion);
				const ended = yield* settle(
					"full",
					{ ...ongoing, terminal: true },
					inventory,
					watched,
					watched.history.filter(({ id }) => id !== completion.id),
					{ rows: 0 },
				);
				expect(completions(ended.history)).toHaveLength(1);
				expect(ended.value.occurrences).toMatchObject([
					{ status: "suppressed", sourceEventId: history[0]?.id },
				]);
			}),
		testTimeout,
	);

	it.effect(
		"replays when an explicit completion at the same time blocks automatically completed progress whose run it cannot rewrite, so deleting it completes the progress again",
		() =>
			Effect.gen(function* () {
				const subject = {
					id: "movie",
					terminal: false,
					episodic: false,
					entitySchemaSlug: "movie",
				};
				const occurredAt = "2026-01-01T12:00:00.000Z";
				const progress = movieProgress(storedId("progress", 0), occurredAt);
				const explicit = {
					...base(storedId("explicit", 0), occurredAt, {
						entityId: "movie",
						sessionEntityId: null,
						entitySchemaSlug: "movie",
					}),
					eventSchemaSlug: "complete",
					orderCreatedAt: "2026-01-01T12:30:00.000Z",
					properties: { consumptionBasis: { total: 120, unit: "minutes", property: "runtime" } },
				};
				const completed = yield* settle("full", subject, [], empty, [progress], { rows: 0 });
				let incremental = completed;
				let full = completed;
				for (const step of [[...completed.history, explicit], [progress]] satisfies ReadonlyArray<
					ReadonlyArray<FoldEvent>
				>) {
					incremental = yield* settle("incremental", subject, [], incremental, step, { rows: 0 });
					full = yield* settle("full", subject, [], full, step, { rows: 0 });
					expect(incremental.history).toEqual(full.history);
					expect(incremental.contributions).toEqual(full.contributions);
					expect(incremental.rollups).toEqual(full.rollups);
				}
				expect(completions(incremental.history)).toMatchObject([
					{ properties: { completionKey: `progress:${progress.id}` } },
				]);
			}),
		testTimeout,
	);
});
