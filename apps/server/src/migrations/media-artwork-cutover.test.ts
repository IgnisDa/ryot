import { expect } from "bun:test";

import { DatabaseSession } from "@ryot-app/kernel-backend/platform/db/session";
import { layer } from "@voila.dev/effect-bun-test";
import { sql } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { legacyDatabaseLayer, mediaPluginId } from "./legacy-database.test-support";
import { MediaArtworkCutoverLive } from "./media-artwork-cutover";

layer(legacyDatabaseLayer("media_artwork_cutover"))((test) => {
	test.effect(
		"moves provider images and localized artwork once while keeping authored images",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				yield* session.run((db) =>
					db.execute(sql`
					INSERT INTO sandbox_provider (id, slug, root_entity_schema_slug, name, information, plugin_id)
					VALUES ('shows', 'show.tmdb', 'show', '{}', '{}', ${mediaPluginId})
				`),
				);
				yield* session.run((db) =>
					db.execute(sql`
					INSERT INTO entity (id, name, provider_id, entity_schema_slug, entity_schema_plugin_id, properties)
					VALUES ('episode', 'Episode', 'shows', 'show-episode', ${mediaPluginId},
						'{"images":[{"type":"remote","purpose":"still","url":"https://image.tmdb.org/t/p/original/still.jpg"}]}'),
						('custom', 'Custom', NULL, 'movie', ${mediaPluginId},
						'{"images":[{"type":"remote","purpose":"cover","url":"https://example.test/cover.jpg"}]}')
				`),
				);
				yield* session.run((db) =>
					db.execute(sql`
					INSERT INTO entity_translation (entity_id, language, source_content_generation, properties)
					VALUES ('episode', 'fr', 1,
						'{"images":[{"type":"remote","purpose":"still","url":"https://image.tmdb.org/t/p/original/still-fr.jpg"}]}')
				`),
				);

				const migrate = Effect.scoped(Layer.build(MediaArtworkCutoverLive));
				yield* migrate;
				yield* migrate;

				expect(
					yield* session.run((db) =>
						db.execute(
							sql`
						SELECT entity.id, entity.properties, entity.content_generation AS generation,
							asset.source_id AS source, asset.asset ->> 'url' AS url,
							translation.properties -> 'localizedArtwork' ->> 'sourceId' AS localized,
							translation.source_content_generation AS "translatedGeneration"
						FROM entity LEFT JOIN entity_provider_asset asset ON asset.entity_id = entity.id
						LEFT JOIN entity_translation translation ON translation.entity_id = entity.id
						ORDER BY entity.id
					`,
							"objects",
						),
					),
				).toEqual([
					{
						url: null,
						source: null,
						id: "custom",
						generation: 1,
						localized: null,
						translatedGeneration: null,
						properties: {
							images: [{ type: "remote", purpose: "cover", url: "https://example.test/cover.jpg" }],
						},
					},
					{
						id: "episode",
						generation: 2,
						source: "/still.jpg",
						translatedGeneration: 2,
						localized: "/still-fr.jpg",
						url: "https://image.tmdb.org/t/p/w300/still.jpg",
						properties: { primaryArtworkSourceId: "/still.jpg" },
					},
				]);
			}),
	);
});
