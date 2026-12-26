import { describe, expect } from "bun:test";

import type { JsonValue } from "@ryot-io/contract/schema/json";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { TimeZone } from "@ryot-io/plugin-kit/schema";
import { inMemoryRyotql } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import type { MediaActivityFollowUpInput } from "../../shared/media-activity-operations";
import { execution } from "../../tests/backend/automations/automation-test-utils";
import definition from "./media-activity-follow-up.sandbox";

const mediaOwner = "media-owner";

const submittedAt = "2026-03-10T09:00:00.000Z";

const entity = (id: string, entitySchemaSlug: string, properties = {}) => ({
	id,
	name: id,
	properties,
	entitySchemaSlug,
	occursAt: "2020-01-01",
	entitySchemaPluginId: mediaOwner,
});

const link = (sourceEntityId: string, targetEntityId: string, relationshipSchemaSlug: string) => ({
	sourceEntityId,
	targetEntityId,
	relationshipSchemaSlug,
	relationshipSchemaPluginId: mediaOwner,
	id: `${sourceEntityId}-${targetEntityId}`,
});

const event = (
	id: string,
	entityId: string,
	eventSchemaSlug: string,
	properties: Record<string, JsonValue> = {},
	occurredAt = submittedAt,
) => ({
	id,
	entityId,
	occurredAt,
	properties,
	eventSchemaSlug,
	sessionEntityId: null,
	eventSchemaPluginId: mediaOwner,
});

const episodeIds = ["episode-1", "episode-2", "episode-3"];

type EventRow = ReturnType<typeof event>;

const savedEvents: readonly EventRow[] = [
	event("movie-complete", "movie-1", "complete", { dateUnknown: true }),
	event("movie-review", "movie-1", "review", { rating: 40 }),
	event("episode-2-complete", "episode-2", "complete"),
];

const hostOf = (events: readonly EventRow[]) =>
	defineSandboxTestHost(definition.manifest, {
		getUserPreferences: () =>
			Effect.succeed({ disableIntegrations: false, timeZone: TimeZone.make("Asia/Tokyo") }),
		executeRyotql: inMemoryRyotql({
			pluginId: mediaOwner,
			tables: {
				event: [...events],
				relationship: [
					link("show-1", "season-1", "show-to-show-season"),
					...episodeIds.map((id) => link("season-1", id, "show-season-to-show-episode")),
				],
				entity: [
					entity("movie-1", "movie"),
					entity("movie-2", "movie"),
					entity("show-1", "show"),
					entity("season-1", "show-season", { seasonNumber: 1 }),
					...episodeIds.map((id, index) =>
						entity(id, "show-episode", { episodeNumber: index + 1 }),
					),
				],
			},
		}),
	});

const run = (
	events: readonly EventRow[],
	input: Record<string, unknown> & Pick<MediaActivityFollowUpInput, "action">,
) =>
	runSandboxTestScript(
		definition,
		{
			submittedAt,
			submissionId: "submission",
			context: { kind: "logged" },
			eventIds: ["movie-complete"],
			...input,
		},
		hostOf(events),
		execution,
	).pipe(
		Effect.map((result) => ({
			context: result.output.followUpContext,
			changes: result.changes?.events?.changes ?? [],
		})),
	);

const followUp = (input: Parameters<typeof run>[1]) =>
	Effect.map(run(savedEvents, input), ({ changes }) => changes);

/** The history once the operation's changes to existing records are saved. */
const saved = (
	events: readonly EventRow[],
	{ changes }: Effect.Success<ReturnType<typeof run>>,
): readonly EventRow[] =>
	events.flatMap((row) => {
		const change = changes.find(
			(item) =>
				(item.kind === "delete" && item.eventId === row.id) ||
				(item.kind === "update" && item.item.eventId === row.id),
		);
		if (change?.kind === "delete") {
			return [];
		}
		if (change?.kind !== "update") {
			return [row];
		}
		const { properties, occurredAt = row.occurredAt } = change.item.patch;
		const kept = Object.entries(row.properties).filter(
			([key]) => properties?.remove.includes(key) !== true,
		);
		return [
			{ ...row, occurredAt, properties: { ...Object.fromEntries(kept), ...properties?.set } },
		];
	});

const dated = (calendarDate: string) =>
	followUp({
		action: { kind: "date", calendarDate },
		eventIds: ["movie-complete", "movie-review"],
	});

const days = (events: readonly EventRow[]) =>
	events.map(({ id, occurredAt }) => [id, occurredAt.slice(0, 10)]);

describe("media activity follow up", () => {
	it.live(
		"moves later activity to a new date, gives it back as the date moves on, and undoes it all",
		() =>
			Effect.gen(function* () {
				const before = [
					event("first", "movie-2", "progress", {}, "2026-03-01T09:00:00.000Z"),
					event("backlog", "movie-2", "backlog", {}, "2026-03-07T09:00:00.000Z"),
					event(
						"later",
						"movie-2",
						"progress",
						{ calendarDate: "2026-03-09" },
						"2026-03-09T00:00:00.000Z",
					),
				];
				const eventIds = ["finish"];
				const logged = [...before, event("finish", "movie-2", "complete")];
				const early = yield* run(logged, {
					eventIds,
					action: { kind: "date", calendarDate: "2026-03-05" },
				});
				const earlyEvents = saved(logged, early);
				expect(days(earlyEvents)).toEqual([
					["first", "2026-03-01"],
					["backlog", "2026-03-05"],
					["later", "2026-03-05"],
					["finish", "2026-03-05"],
				]);
				const next = yield* run(earlyEvents, {
					eventIds,
					context: early.context,
					action: { kind: "date", calendarDate: "2026-03-08" },
				});
				const nextEvents = saved(earlyEvents, next);
				expect(days(nextEvents)).toEqual([
					["first", "2026-03-01"],
					["backlog", "2026-03-07"],
					["later", "2026-03-08"],
					["finish", "2026-03-08"],
				]);
				const undone = yield* run(nextEvents, {
					eventIds,
					context: next.context,
					action: { kind: "undo" },
				});
				expect(saved(nextEvents, undone)).toEqual(before);
				const without = nextEvents.filter(({ id }) => id !== "later");
				expect(
					(yield* run(without, { eventIds, context: next.context, action: { kind: "undo" } }))
						.changes,
				).toMatchObject([{ kind: "delete" }, { item: { eventId: "backlog" } }]);
			}),
		testTimeout,
	);

	it.live.each([
		["on another day", { calendarDate: "2026-03-04" }, "2026-03-04T09:00:00.000Z"],
		["as unknown", { dateUnknown: true }, "2026-03-05T14:59:59.999Z"],
	] as const)(
		"leaves moved activity that was since dated %s",
		([, properties, occurredAt]) =>
			Effect.gen(function* () {
				const later = event("later", "movie-2", "progress", {}, "2026-03-09T09:00:00.000Z");
				const eventIds = ["finish"];
				const logged = [later, event("finish", "movie-2", "complete")];
				const early = yield* run(logged, {
					eventIds,
					action: { kind: "date", calendarDate: "2026-03-05" },
				});
				const elsewhere = event("later", "movie-2", "progress", properties, occurredAt);
				const edited = [elsewhere, ...saved(logged, early).filter(({ id }) => id !== elsewhere.id)];
				const undone = yield* run(edited, {
					eventIds,
					context: early.context,
					action: { kind: "undo" },
				});
				expect(saved(edited, undone)).toEqual([elsewhere]);
			}),
		testTimeout,
	);

	it.live(
		"moves progress on an unknown date without giving it a day",
		() =>
			Effect.gen(function* () {
				const unknown = event(
					"later",
					"movie-2",
					"progress",
					{ dateUnknown: true },
					"2026-03-09T09:00:00.000Z",
				);
				const logged = [unknown, event("finish", "movie-2", "complete")];
				const moved = saved(
					logged,
					yield* run(logged, {
						eventIds: ["finish"],
						action: { kind: "date", calendarDate: "2026-03-05" },
					}),
				);
				expect(moved[0]).toMatchObject({ occurredAt: moved[1]?.occurredAt });
				expect(moved[0]?.properties).toEqual({ dateUnknown: true });
			}),
		testTimeout,
	);

	it.live(
		"marks earlier episodes on the day the activity was moved to",
		() =>
			Effect.gen(function* () {
				const events = [event("finish", "episode-3", "complete")];
				const eventIds = ["finish"];
				const moved = yield* run(events, {
					eventIds,
					action: { kind: "date", calendarDate: "2026-03-05" },
					context: {
						kind: "logged",
						earlier: {
							kind: "show",
							when: { kind: "now" },
							parentEntityId: "show-1",
							episodeEntityId: "episode-3",
						},
					},
				});
				const marked = yield* run(events, {
					eventIds,
					context: moved.context,
					action: { kind: "more" },
				});
				expect(marked.changes.length).toBeGreaterThan(0);
				for (const change of marked.changes) {
					expect(change).toMatchObject({ properties: { calendarDate: "2026-03-05" } });
				}
			}),
		testTimeout,
	);

	it.live(
		"undoes everything the submission saved, and restores what a delete removed",
		() =>
			Effect.gen(function* () {
				expect(
					yield* followUp({
						action: { kind: "undo" },
						eventIds: ["movie-complete", "movie-review", "gone"],
					}),
				).toEqual<unknown>([
					{ kind: "delete", eventId: "movie-complete", itemIdentity: "delete:movie-complete" },
					{ kind: "delete", eventId: "movie-review", itemIdentity: "delete:movie-review" },
				]);
				const removed = {
					entityId: "movie-1",
					eventSchemaSlug: "complete",
					occurredAt: "2026-01-01T00:00:00.000Z",
					properties: { consumedOn: ["Netflix"] },
				};
				expect(
					yield* followUp({
						eventIds: [],
						action: { kind: "undo" },
						context: { kind: "deleted", events: [removed] },
					}),
				).toEqual<unknown>([
					{
						kind: "create",
						itemIdentity: "restore:0",
						eventSchemaSlug: "complete",
						properties: removed.properties,
						occurredAt: removed.occurredAt,
						entity: { kind: "existing", entityId: "movie-1" },
					},
				]);
			}),
		testTimeout,
	);

	it.live(
		"moves the activity to the chosen day, never past the submission, and leaves the review alone",
		() =>
			Effect.gen(function* () {
				expect(yield* dated("2026-03-01")).toMatchObject([
					{
						kind: "update",
						item: {
							eventId: "movie-complete",
							patch: {
								occurredAt: "2026-03-01T14:59:59.999Z",
								properties: { remove: ["dateUnknown"], set: { calendarDate: "2026-03-01" } },
							},
						},
					},
				]);
				expect(yield* dated("2026-03-11")).toMatchObject([
					{ item: { patch: { occurredAt: submittedAt } } },
				]);
			}),
		testTimeout,
	);

	it.live(
		"creates one review tied to the completion, then changes that review",
		() =>
			Effect.gen(function* () {
				const context = { kind: "logged", rateEntityId: "movie-1" };
				const action = { rating: 80, kind: "rate" } as const;
				expect(yield* followUp({ action, context })).toMatchObject([
					{
						kind: "create",
						eventSchemaSlug: "review",
						entity: { entityId: "movie-1" },
						properties: { rating: 80, consumptionEventId: "movie-complete" },
					},
				]);
				expect(
					yield* followUp({ action, context, eventIds: ["movie-complete", "movie-review"] }),
				).toMatchObject([
					{
						kind: "update",
						item: { eventId: "movie-review", patch: { properties: { set: { rating: 80 } } } },
					},
				]);
			}),
		testTimeout,
	);

	it.live(
		"marks only the earlier episodes that are still unwatched",
		() =>
			Effect.gen(function* () {
				expect(
					yield* followUp({
						eventIds: [],
						action: { kind: "more" },
						context: {
							kind: "logged",
							earlier: {
								kind: "show",
								when: { kind: "now" },
								parentEntityId: "show-1",
								episodeEntityId: "episode-3",
								details: { consumedOn: ["Netflix"] },
							},
						},
					}),
				).toMatchObject([
					{
						kind: "create",
						occurredAt: submittedAt,
						eventSchemaSlug: "complete",
						entity: { entityId: "episode-1" },
						properties: { consumedOn: ["Netflix"] },
					},
				]);
			}),
		testTimeout,
	);
});
