import { describe, expect } from "bun:test";

import type { JsonValue } from "@ryot-io/contract/schema/json";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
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

const host = defineSandboxTestHost(definition.manifest, {
	executeRyotql: inMemoryRyotql({
		pluginId: mediaOwner,
		tables: {
			relationship: [
				link("show-1", "season-1", "show-to-show-season"),
				...episodeIds.map((id) => link("season-1", id, "show-season-to-show-episode")),
			],
			entity: [
				entity("movie-1", "movie"),
				entity("movie-2", "movie"),
				entity("show-1", "show"),
				entity("season-1", "show-season", { seasonNumber: 1 }),
				...episodeIds.map((id, index) => entity(id, "show-episode", { episodeNumber: index + 1 })),
			],
			event: [
				event("movie-complete", "movie-1", "complete", { dateUnknown: true }),
				event("movie-review", "movie-1", "review", { rating: 40 }),
				event("episode-2-complete", "episode-2", "complete"),
				event("movie-2-backlog", "movie-2", "backlog", {}, "2026-03-08T09:00:00.000Z"),
				event("movie-2-first", "movie-2", "progress", {}, "2026-03-01T09:00:00.000Z"),
				event("movie-2-later", "movie-2", "progress", {}, "2026-03-09T09:00:00.000Z"),
				event("movie-2-complete", "movie-2", "complete"),
			],
		},
	}),
});

const followUp = (input: Record<string, unknown> & Pick<MediaActivityFollowUpInput, "action">) =>
	runSandboxTestScript(
		definition,
		{
			submittedAt,
			submissionId: "submission",
			context: { kind: "logged" },
			eventIds: ["movie-complete"],
			...input,
		},
		host,
		execution,
	).pipe(Effect.map((result) => result.changes?.events?.changes));

const dated = (calendarDate: string) =>
	followUp({
		action: { kind: "date", calendarDate },
		eventIds: ["movie-complete", "movie-review"],
	});

describe("media activity follow up", () => {
	it.live(
		"keeps a finish closed when it is dated before progress of the same run",
		() =>
			Effect.gen(function* () {
				const at = { occurredAt: "2026-03-05T00:00:00.000Z" };
				expect(
					yield* followUp({
						eventIds: ["movie-2-complete"],
						action: { kind: "date", calendarDate: "2026-03-05" },
					}),
				).toMatchObject([
					{ kind: "update", item: { patch: at, eventId: "movie-2-complete" } },
					{ kind: "update", item: { patch: at, eventId: "movie-2-later" } },
					{ kind: "update", item: { patch: at, eventId: "movie-2-backlog" } },
				]);
				const before = { calendarDate: null, id: "movie-2-later", occurredAt: submittedAt };
				expect(
					yield* followUp({
						action: { kind: "undo" },
						eventIds: ["movie-2-complete"],
						context: { kind: "logged", moved: [before] },
					}),
				).toMatchObject([
					{ kind: "delete", eventId: "movie-2-complete" },
					{
						kind: "update",
						item: { eventId: "movie-2-later", patch: { occurredAt: submittedAt } },
					},
				]);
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
								occurredAt: "2026-03-01T00:00:00.000Z",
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
