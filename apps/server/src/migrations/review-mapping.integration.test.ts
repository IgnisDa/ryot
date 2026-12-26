import { expect } from "bun:test";

import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { insertUsers, legacyDatabaseLayer, mediaPluginId } from "./legacy-database.test-support";
import { buildReviewMigrationSql } from "./review-mapping";
import { withReservedConnection } from "./shared";

const migratedRatings = [
	["ordinary", "85"],
	["ordinary-unrated", null],
	["tenfold", "70"],
	["tenfold-later", "85"],
	["tenfold-top", "100"],
	["twentyfold", "30"],
	["twentyfold-top", "100"],
];

layer(legacyDatabaseLayer("legacy_review_ratings"))((test) => {
	test.effect(
		"brings each user's oversized ratings back to the 0-100 scale they were given on",
		() =>
			withReservedConnection((connection) =>
				Effect.gen(function* () {
					yield* insertUsers(connection, ["ordinary", "tenfold", "twentyfold"]);
					yield* connection.executeRaw(
						`DO $$ BEGIN
					INSERT INTO "metadata" ("id", "lot", "source", "identifier", "title")
					VALUES ('movie', 'movie', 'tmdb', '1', 'Synthetic Movie');
					INSERT INTO "entity" ("id", "name", "entity_schema_slug", "entity_schema_plugin_id", "properties")
					VALUES ('movie', 'Synthetic Movie', 'movie', '${mediaPluginId}', '{}');
					INSERT INTO "review" ("id", "user_id", "metadata_id", "rating", "text")
					VALUES ('ordinary', 'ordinary', 'movie', 85, NULL),
						('ordinary-unrated', 'ordinary', 'movie', NULL, 'Text only.'),
						('tenfold', 'tenfold', 'movie', 700, NULL),
						('tenfold-top', 'tenfold', 'movie', 1000, NULL),
						('tenfold-later', 'tenfold', 'movie', 85, NULL),
						('twentyfold', 'twentyfold', 'movie', 600, NULL),
						('twentyfold-top', 'twentyfold', 'movie', 2000, NULL);
					END $$`,
						[],
					);
					yield* connection.executeRaw(buildReviewMigrationSql(mediaPluginId), []);
					expect(
						yield* connection.executeValues(
							`SELECT id, trim_scale((properties ->> 'rating')::numeric)::text FROM "event" ORDER BY id`,
							[],
						),
					).toEqual(migratedRatings);
				}),
			),
	);
});
