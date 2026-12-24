import { expect } from "bun:test";

import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { insertUsers, legacyDatabaseLayer, mediaPluginId } from "./legacy-database.test-support";
import { buildNotificationPlatformMigrationSql } from "./notification-platform-mapping";
import { withReservedConnection } from "./shared";

const fitnessPluginId = "fitness";

layer(legacyDatabaseLayer("legacy_notification_platforms"))((test) => {
	test.effect("turns off the notifications a V1 channel did not send", () =>
		withReservedConnection((connection) =>
			Effect.gen(function* () {
				yield* insertUsers(connection, ["reader"]);
				yield* connection.executeRaw(
					`CREATE TABLE "old_notification_platform" (
						"id" text PRIMARY KEY, "lot" text NOT NULL, "created_on" timestamptz NOT NULL DEFAULT now(),
						"platform_specifics" jsonb NOT NULL, "user_id" text NOT NULL, "is_disabled" boolean,
						"configured_events" text[] NOT NULL
					)`,
					[],
				);
				yield* connection.executeRaw(
					`INSERT INTO "old_notification_platform" ("id", "lot", "platform_specifics", "user_id", "configured_events")
					SELECT id, 'ntfy', '{"t": "Ntfy", "d": {"topic": "reader"}}', 'reader', events
					FROM (VALUES
						('some', ARRAY[
							'review_posted', 'metadata_status_changed', 'outdated_seen_entries',
							'metadata_episode_released', 'metadata_published', 'metadata_release_date_changed',
							'metadata_episode_name_changed', 'metadata_episode_images_changed',
							'metadata_number_of_seasons_changed', 'metadata_chapters_or_episodes_changed',
							'integration_disabled_due_to_too_many_errors', 'person_metadata_group_associated'
						]),
						('none', ARRAY[]::text[])
					) AS platform (id, events)`,
					[],
				);

				yield* connection.executeRaw(
					buildNotificationPlatformMigrationSql({ mediaPluginId, fitnessPluginId }),
					[],
				);

				const read = (id: string) =>
					connection.execute(
						`SELECT type->>'slug' AS "slug", type->>'pluginId' AS "pluginId"
						FROM "notification_channel", jsonb_array_elements("disabled_types") AS type
						WHERE "id" = $1 ORDER BY 1`,
						[id],
						undefined,
					);
				expect(yield* read("some")).toEqual([
					{ pluginId: mediaPluginId, slug: "company.media.associated" },
					{ pluginId: mediaPluginId, slug: "media.episodes-available" },
					{ pluginId: mediaPluginId, slug: "person.media.associated" },
					{ pluginId: null, slug: "reminder.due" },
					{ slug: "workout.created", pluginId: fitnessPluginId },
				]);
				expect(yield* read("none")).toHaveLength(19);
			}),
		),
	);
});
