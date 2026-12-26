import { expect } from "bun:test";

import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { insertUsers, legacyDatabaseLayer } from "./legacy-database.test-support";
import {
	buildLegacySavedViewStateMigrationSql,
	legacySavedViewTargets,
} from "./saved-view-mapping";
import { withReservedConnection } from "./shared";

layer(legacyDatabaseLayer("legacy_interests"))((test) => {
	test.effect("distinguishes omitted interests from none and preserves a later manual choice", () =>
		withReservedConnection((connection) =>
			Effect.gen(function* () {
				const users = ["missing", "empty", "selected"];
				yield* insertUsers(connection, users);
				yield* connection.executeRaw(
					`DO $$ BEGIN
						CREATE TEMP TABLE old_user (id text PRIMARY KEY, preferences jsonb);
						INSERT INTO old_user VALUES
							('missing','{}'),
							('empty','{"features_enabled":{"media":{"specific":[]}}}'),
							('selected','{"features_enabled":{"media":{"specific":["book"]},"fitness":{"workouts":false},"analytics":{"enabled":false}}}');
						CREATE TEMP TABLE plugin (id text PRIMARY KEY, active_revision_id text);
						INSERT INTO plugin VALUES ('media','media-revision'), ('fitness','fitness-revision');
						CREATE TEMP TABLE definition_saved_view (slug text,plugin_revision_id text,sort_order int);
						END $$`,
					[],
				);
				for (const [owner, slugs] of Object.entries(legacySavedViewTargets)) {
					yield* connection.execute(
						`INSERT INTO definition_saved_view SELECT value, $1::text, 0 FROM unnest(string_to_array($2::text, ',')) AS value`,
						[owner === "kernel" ? null : `${owner}-revision`, slugs.join(",")],
						undefined,
					);
				}
				const statement = buildLegacySavedViewStateMigrationSql(
					users.map((userId) => ({
						userId,
						mediaInstallationId: `${userId}-media`,
						fitnessInstallationId: `${userId}-fitness`,
					})),
					{ mediaPluginId: "media", fitnessPluginId: "fitness" },
				);
				const choices = () =>
					connection.execute(
						`SELECT application_id AS owner, selection = '[]'::jsonb AS empty,
 selection ? 'k:analytics' AS analytics,
 selection ? ('v:' || application_id || '-media:all-books') AS books,
 selection ? ('v:' || application_id || '-media:all-movies') AS movies,
 selection ? ('v:' || application_id || '-fitness:all-workouts') AS workouts,
 selection ? ('v:' || application_id || '-fitness:all-measurements') AS measurements
 FROM application_revision ORDER BY application_id`,
						[],
						undefined,
					);
				yield* connection.executeRaw(statement, []);
				const unselected = {
					empty: false,
					books: false,
					movies: false,
					owner: "empty",
					workouts: true,
					analytics: true,
					measurements: true,
				};
				expect(yield* choices()).toEqual([
					unselected,
					{
						books: true,
						empty: false,
						movies: false,
						workouts: false,
						analytics: false,
						owner: "selected",
						measurements: true,
					},
				]);
				yield* connection.executeRaw(
					"UPDATE application_revision SET selection='[]' WHERE application_id='selected'",
					[],
				);
				yield* connection.executeRaw(statement, []);
				expect(yield* choices()).toEqual([
					unselected,
					{
						empty: true,
						books: false,
						movies: false,
						workouts: false,
						analytics: false,
						owner: "selected",
						measurements: false,
					},
				]);
				expect(
					yield* connection.execute(
						`SELECT user_id FROM upgrade_outcome WHERE source_kind='preferences' AND status='transferred' ORDER BY user_id`,
						[],
						undefined,
					),
				).toEqual([{ user_id: "empty" }, { user_id: "selected" }]);
			}),
		),
	);
});
