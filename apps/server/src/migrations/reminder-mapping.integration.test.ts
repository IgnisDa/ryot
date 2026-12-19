import { expect } from "bun:test";

import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { insertUsers, legacyDatabaseLayer, mediaPluginId } from "./legacy-database.test-support";
import { buildReminderMigrationSql } from "./reminder-mapping";
import { withReservedConnection } from "./shared";

layer(legacyDatabaseLayer("legacy_reminders"))((test) => {
	test.effect("imports a payload keyed by the V1 template field names as needs scheduling", () =>
		withReservedConnection((connection) =>
			Effect.gen(function* () {
				yield* insertUsers(connection, ["reader"]);
				yield* connection.executeRaw(
					`DO $$ BEGIN
					INSERT INTO "entity" ("id", "external_id", "name", "entity_schema_slug", "entity_schema_plugin_id")
					VALUES ('movie', '1', 'Synthetic Movie', 'movie', '${mediaPluginId}');
					INSERT INTO "collection" ("id", "user_id", "name") VALUES ('reminders', 'reader', 'Reminders');
					INSERT INTO "collection_to_entity" ("id", "collection_id", "metadata_id", "information")
					VALUES ('membership', 'reminders', 'movie', '{"Text": "Watch it", "Reminder": "2026-03-02"}');
					END $$`,
					[],
				);

				yield* connection.executeRaw(buildReminderMigrationSql(), []);

				expect(
					yield* connection.execute(
						`SELECT "user_id" AS "userId", "entity_id" AS "entityId", "entity_title" AS "entityTitle",
							"message", "state", "original_schedule" AS "originalSchedule" FROM "reminder"`,
						[],
						undefined,
					),
				).toEqual([
					{
						userId: "reader",
						entityId: "movie",
						message: "Watch it",
						state: "needs-scheduling",
						entityTitle: "Synthetic Movie",
						originalSchedule: {
							dueAt: null,
							timezone: null,
							date: "2026-03-02",
							mayHaveSent: false,
						},
					},
				]);
			}),
		),
	);
});
