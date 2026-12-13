import { expect } from "bun:test";

import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import {
	migrateLegacyHistory,
	seedLegacyHistory,
	userAEvents,
} from "./history-handoff.test-support";
import { legacyDatabaseLayer, mediaPluginId } from "./legacy-database.test-support";
import { buildReviewConsumptionMigrationSql } from "./review-consumption-mapping";
import { buildReviewMigrationSql } from "./review-mapping";
import { withReservedConnection } from "./shared";
import { authoredItemOutcomes } from "./upgrade-outcomes";

const sourceRecord = Schema.Struct({
	id: Schema.String,
	kind: Schema.String,
	userId: Schema.String,
});
const nullableText = Schema.NullOr(Schema.String);
const reconciledRecord = Schema.Struct({
	...sourceRecord.fields,
	issue: nullableText,
	eventKind: nullableText,
	eventOwner: nullableText,
	eventTarget: nullableText,
	pendingOwner: nullableText,
});
const handedOffSentence =
	"so this watch was handed to a Media history import run for its user, which fetches the title from its provider before recording it.";

layer(legacyDatabaseLayer("legacy_history_staging"))((test) => {
	test.effect(
		"stages absent watches and reviews on provider parents, including disabled users', and clears only their parents' population",
		() =>
			withReservedConnection((connection) =>
				Effect.gen(function* () {
					yield* seedLegacyHistory(connection);
					const sourceRecords = yield* connection
						.execute(
							`SELECT 'seen' AS kind, id, user_id AS "userId" FROM "seen"
						UNION ALL
						SELECT 'review', id, user_id FROM "review"
						ORDER BY kind, id`,
							[],
							undefined,
						)
						.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(sourceRecord))));
					yield* migrateLegacyHistory(connection);

					const staged = () =>
						connection.execute(
							`SELECT "legacy_kind" AS "kind", "legacy_record_id" AS "recordId", "user_id" AS "userId",
								"plugin_id" AS "pluginId", "parent_entity_id" AS "parentId", "title",
								"external_id" AS "externalId", "provider_slug" AS "providerSlug",
								"entity_schema_slug" AS "entitySchemaSlug", "event"
							FROM "legacy_history_handoff" ORDER BY "legacy_record_id"`,
							[],
							undefined,
						);
					const parent = {
						parentId: "show",
						externalId: "1399",
						pluginId: mediaPluginId,
						title: "Synthetic Show",
						entitySchemaSlug: "show",
						providerSlug: "show.tmdb",
					};
					const userBEvent = {
						eventSchemaSlug: "complete",
						episode: { type: "show", seasonNumber: 2, episodeNumber: 2 },
					};
					const expectedStaged = [
						{
							...parent,
							kind: "review",
							userId: "user-a",
							recordId: "review-episode",
							event: userAEvents.reviewEpisode,
						},
						{
							...parent,
							kind: "review",
							userId: "user-a",
							recordId: "review-season",
							event: userAEvents.reviewSeason,
						},
						{
							...parent,
							kind: "seen",
							userId: "user-b",
							recordId: "seen-b",
							event: {
								...userBEvent,
								occurredAt: "2024-04-01T00:00:00.000Z",
								properties: { dateUnknown: true, sourceRun: "seen:seen-b" },
							},
						},
						{
							...parent,
							kind: "seen",
							userId: "user-c",
							recordId: "seen-c",
							event: {
								...userBEvent,
								occurredAt: "2024-04-02T00:00:00.000Z",
								properties: { dateUnknown: true, sourceRun: "seen:seen-c" },
							},
						},
						{
							...parent,
							kind: "seen",
							userId: "user-a",
							recordId: "seen-complete",
							event: userAEvents.seenComplete,
						},
						{
							...parent,
							kind: "seen",
							userId: "user-d",
							recordId: "seen-disabled",
							event: {
								eventSchemaSlug: "complete",
								occurredAt: "2024-04-03T00:00:00.000Z",
								episode: { type: "show", seasonNumber: 2, episodeNumber: 1 },
								properties: { dateUnknown: true, sourceRun: "seen:seen-disabled" },
							},
						},
						{
							...parent,
							kind: "seen",
							userId: "user-a",
							recordId: "seen-progress",
							event: userAEvents.seenProgress,
						},
					];
					expect(yield* staged()).toEqual(expectedStaged);

					const events = () =>
						connection.execute(
							`SELECT "event_schema_slug" AS "slug", "entity_id" AS "entityId", "user_id" AS "userId"
							FROM "event" ORDER BY "event_schema_slug"`,
							[],
							undefined,
						);
					const expectedEvents = [
						{ slug: "complete", userId: "user-a", entityId: "show-s1e1" },
						{ slug: "dropped", entityId: "show", userId: "user-a" },
						{ slug: "review", userId: "user-a", entityId: "show-s1e1" },
					];
					expect(yield* events()).toEqual(expectedEvents);

					const reconcile = () =>
						connection
							.execute(
								`WITH sources AS (
								SELECT 'seen' AS kind, id, user_id FROM "seen"
								UNION ALL
								SELECT 'review', id, user_id FROM "review"
							), issues AS (
								SELECT DISTINCT details.detail ->> 'key' AS id, report.code
								FROM "migration_report_detail" details
								JOIN "migration_report" report ON report.seq = details.report_seq
								WHERE report.level = 'warning'
							)
							SELECT source.kind, source.id, source.user_id AS "userId",
								event.user_id AS "eventOwner", event.entity_id AS "eventTarget",
								event.event_schema_slug AS "eventKind",
								staged.user_id AS "pendingOwner", issues.code AS "issue"
							FROM sources source
							LEFT JOIN "event" event ON
								(source.kind = 'review' AND event.id = source.id)
								OR (source.kind = 'seen' AND event.properties ->> 'sourceRun' = 'seen:' || source.id)
							LEFT JOIN "legacy_history_handoff" staged
								ON staged.legacy_kind = source.kind AND staged.legacy_record_id = source.id
							LEFT JOIN issues ON issues.id = source.id
							ORDER BY source.kind, source.id`,
								[],
								undefined,
							)
							.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(reconciledRecord))));
					const reconciled = yield* reconcile();
					expect(reconciled.map(({ id, kind, userId }) => ({ id, kind, userId }))).toEqual([
						...sourceRecords,
					]);
					expect(
						reconciled.map(({ id, issue, eventKind, eventOwner, eventTarget, pendingOwner }) => [
							id,
							eventOwner,
							eventTarget,
							eventKind,
							pendingOwner,
							issue,
						]),
					).toEqual([
						["review-custom", null, null, null, null, "review-episode-absent"],
						["review-episode", null, null, null, "user-a", "review-episode-handed-off"],
						["review-present", "user-a", "show-s1e1", "review", null, null],
						["review-season", null, null, null, "user-a", "review-season-handed-off"],
						["seen-b", null, null, null, "user-b", "seen-episode-handed-off"],
						["seen-c", null, null, null, "user-c", "seen-episode-handed-off"],
						["seen-complete", null, null, null, "user-a", "seen-episode-handed-off"],
						["seen-custom", null, null, null, null, "seen-episode-absent"],
						["seen-disabled", null, null, null, "user-d", "seen-episode-handed-off"],
						["seen-dropped", "user-a", "show", "dropped", null, "seen-episode-absent"],
						["seen-present", "user-a", "show-s1e1", "complete", null, null],
						["seen-progress", null, null, null, "user-a", "seen-episode-handed-off"],
					]);

					const populated = () =>
						connection.execute(
							`SELECT "id", "populated_at" IS NOT NULL AS "populated" FROM "entity"
							WHERE "entity_schema_slug" = 'show' ORDER BY "id"`,
							[],
							undefined,
						);
					expect(yield* populated()).toEqual([
						{ populated: false, id: "custom-show" },
						{ populated: true, id: "other-show" },
						{ id: "show", populated: false },
					]);

					expect(
						yield* connection.execute(
							`SELECT report.phase, report.code, report.count,
								array_agg(detail.detail ->> 'key' ORDER BY detail.detail ->> 'key') AS "keys"
							FROM "migration_report" report
							INNER JOIN "migration_report_detail" detail ON detail.report_seq = report.seq
							WHERE report.level = 'warning'
							GROUP BY report.seq ORDER BY report.seq`,
							[],
							undefined,
						),
					).toEqual([
						{
							count: 1,
							keys: ["review-season"],
							phase: "review -> event",
							code: "review-season-handed-off",
						},
						{
							count: 1,
							keys: ["review-custom"],
							phase: "review -> event",
							code: "review-episode-absent",
						},
						{
							count: 1,
							keys: ["review-episode"],
							phase: "review -> event",
							code: "review-episode-handed-off",
						},
						{
							count: 2,
							phase: "seen -> event",
							code: "seen-episode-absent",
							keys: ["seen-custom", "seen-dropped"],
						},
						{
							count: 5,
							phase: "seen -> event",
							code: "seen-episode-handed-off",
							keys: ["seen-b", "seen-c", "seen-complete", "seen-disabled", "seen-progress"],
						},
					]);
					expect(
						yield* connection.execute(
							`SELECT detail.detail ->> 'sentence' AS "sentence" FROM "migration_report_detail" detail
							WHERE detail.detail ->> 'key' IN ('seen-complete', 'seen-progress')
							ORDER BY detail.detail ->> 'key'`,
							[],
							undefined,
						),
					).toEqual([
						{
							sentence: `The show's stored season list has no season 2 — it has seasons 1 — ${handedOffSentence}`,
						},
						{
							sentence: `Season 1 is in the show's stored season list but has no episode 5, ${handedOffSentence}`,
						},
					]);

					yield* connection.executeRaw(buildReviewMigrationSql(mediaPluginId), []);
					yield* migrateLegacyHistory(connection);
					expect(yield* reconcile()).toEqual(reconciled);
					expect(yield* staged()).toEqual(expectedStaged);
					expect(yield* events()).toEqual(expectedEvents);
					expect(yield* populated()).toEqual([
						{ populated: false, id: "custom-show" },
						{ populated: true, id: "other-show" },
						{ id: "show", populated: false },
					]);
					yield* connection.executeRaw(
						`UPDATE seen SET review_id='review-present' WHERE id='seen-custom'`,
						[],
					);
					yield* connection.executeRaw(buildReviewConsumptionMigrationSql(mediaPluginId), []);
					expect(
						yield* connection.execute(
							`SELECT status, reason, entity_id FROM upgrade_outcome WHERE source_id='review-present'`,
							[],
							undefined,
						),
					).toEqual([{ reason: "unlinked", status: "attention", entity_id: "show-s1e1" }]);
					yield* connection.executeRaw(authoredItemOutcomes("metadata"), []);
					expect(
						yield* connection.execute(
							`SELECT user_id,entity_id FROM upgrade_outcome WHERE source_kind='metadata'`,
							[],
							undefined,
						),
					).toEqual([{ user_id: "user-a", entity_id: "custom-show" }]);
				}),
			),
	);
});
