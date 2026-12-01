import { ProviderAssetRepository } from "@ryot-app/kernel-backend/modules/entities/providers/asset-repository";
import { DatabaseSession } from "@ryot-app/kernel-backend/platform/db/session";
import { normalizeStoredTmdbArtwork } from "@ryot-app/media-plugin/backend/lib/vendors/tmdb-artwork";
import {
	MediaImageListSchema,
	MediaImageSchema,
	providerArtworkAsset,
} from "@ryot-app/media-plugin/shared/media-image";
import { PLUGIN_PACKAGE_ID } from "@ryot-app/media-plugin/shared/plugin-identity";
import { sql } from "drizzle-orm";
import { Effect, Layer, Schema } from "effect";

import { bulkTransactionSettingsSql, disableOccursAtSql, enableOccursAtSql } from "./bulk-load";

const phase = "media artwork -> provider asset inventory";
const ArtworkRows = Schema.Array(
	Schema.Struct({
		id: Schema.String,
		tmdb: Schema.Boolean,
		episode: Schema.Boolean,
		images: MediaImageListSchema,
		localized: Schema.Record(Schema.String, MediaImageSchema),
	}),
);
const decodeArtworkRows = Schema.decodeUnknownEffect(ArtworkRows);

export const MediaArtworkCutoverLive = Layer.effectDiscard(
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const repository = yield* ProviderAssetRepository;
		yield* session.transaction(
			Effect.gen(function* () {
				const [completion] = yield* session.run((db) =>
					db.execute<{ completed: boolean }>(
						sql`SELECT EXISTS (SELECT 1 FROM "migration_report" WHERE phase = ${phase}) AS completed`,
						"objects",
					),
				);
				if (completion === undefined) {
					return yield* Effect.die(
						new Error(
							"Media artwork migration could not read its completion state. Keep the database and report this migration defect.",
						),
					);
				}
				if (completion.completed) {
					return yield* Effect.void;
				}

				for (const statement of [bulkTransactionSettingsSql, disableOccursAtSql]) {
					yield* session.run((db) => db.execute(sql.raw(statement)));
				}
				let cursor: null | string = null;
				let count = 0;
				for (;;) {
					const page = yield* session.run((db) =>
						db.execute<{ id: string }>(
							sql`
					SELECT id FROM "entity"
					WHERE ${cursor === null ? sql`TRUE` : sql`id > ${cursor}`}
						AND ((populated_at IS NOT NULL AND external_id IS NOT NULL)
							OR jsonb_typeof(properties -> 'images') = 'array'
							OR EXISTS (SELECT 1 FROM "entity_translation" translation WHERE translation.entity_id = entity.id))
					ORDER BY id LIMIT 5000
				`,
							"objects",
						),
					);
					const pageEnd = page.at(-1);
					if (pageEnd === undefined) {
						break;
					}
					cursor = pageEnd.id;
					yield* repository.registerBackfill(page.map(({ id }) => id));
					const rows: typeof ArtworkRows.Type = yield* session
						.run((db) =>
							db.execute(
								sql`
					SELECT entity.id, entity.entity_schema_slug IN ('show-episode', 'podcast-episode') AS episode, entity.properties -> 'images' AS images, artwork.localized,
							provider.slug LIKE '%.tmdb' AS tmdb
					FROM "entity" entity
					JOIN "plugin" owner ON owner.id = entity.entity_schema_plugin_id
					JOIN "sandbox_provider" provider ON provider.id = entity.provider_id
					CROSS JOIN LATERAL (
						SELECT COALESCE(jsonb_object_agg(translation.language, translation.properties -> 'images' -> 0), '{}') AS localized
						FROM "entity_translation" translation
						WHERE translation.entity_id = entity.id
							AND jsonb_typeof(translation.properties -> 'images' -> 0) = 'object'
					) artwork
					WHERE owner.package_id = ${PLUGIN_PACKAGE_ID} AND owner.owner_user_id IS NULL
						AND (jsonb_typeof(entity.properties -> 'images') = 'array' OR artwork.localized <> '{}')
						AND entity.id IN (SELECT jsonb_array_elements_text(${JSON.stringify(page.map(({ id }) => id))}::jsonb))
				`,
								"objects",
							),
						)
						.pipe(Effect.flatMap(decodeArtworkRows));
					const patches = rows.map(({ id, tmdb, images, episode, localized }) => {
						const normalize = tmdb
							? normalizeStoredTmdbArtwork
							: (image: typeof MediaImageSchema.Type) => image;
						const assets = (images ?? []).map(normalize).flatMap((image) => {
							const asset = providerArtworkAsset(image);
							return asset ? [asset] : [];
						});
						return {
							id,
							assets,
							episode,
							images: images?.filter((image) => image.type !== "remote") ?? null,
							localized: Object.fromEntries(
								Object.entries(localized).map(([language, image]) => [language, normalize(image)]),
							),
						};
					});
					const [updated] = yield* session.run((db) =>
						db.execute<{ count: number }>(
							sql`
					WITH patch AS (
						SELECT *
						FROM jsonb_to_recordset(${JSON.stringify(patches)}::jsonb) AS row_patch(id text, episode boolean, images jsonb, assets jsonb, localized jsonb)
					), seeded AS (
						INSERT INTO entity_provider_asset (entity_id, generation, source_id, position, asset, purpose, published, is_primary)
						SELECT patch.id, 'details', artwork.asset ->> 'sourceId',
							row_number() OVER (PARTITION BY patch.id ORDER BY artwork.ordinal) - 1,
							artwork.asset, artwork.asset ->> 'purpose', true,
							row_number() OVER (PARTITION BY patch.id, artwork.asset ->> 'purpose' ORDER BY artwork.ordinal) = 1
						FROM patch CROSS JOIN LATERAL (
							SELECT DISTINCT ON (source.asset ->> 'sourceId') source.asset, source.ordinal
							FROM jsonb_array_elements(patch.assets) WITH ORDINALITY AS source(asset, ordinal)
							ORDER BY source.asset ->> 'sourceId', source.ordinal
						) artwork
						ON CONFLICT DO NOTHING
					), changed AS (
						UPDATE "entity" entity
						SET properties = (CASE WHEN patch.images = '[]'::jsonb
									THEN entity.properties - 'images'
									ELSE jsonb_set(entity.properties, '{images}', patch.images) END)
								|| CASE WHEN patch.episode
									THEN jsonb_build_object('primaryArtworkSourceId', patch.assets -> 0 -> 'sourceId')
									ELSE '{}'::jsonb END,
							content_generation = entity.content_generation + 1
						FROM patch
						WHERE entity.id = patch.id AND patch.images IS NOT NULL
							AND (patch.images = '[]'::jsonb OR entity.properties -> 'images' IS DISTINCT FROM patch.images)
						RETURNING entity.id, entity.content_generation
					), translations AS (
						UPDATE "entity_translation" translation
						SET source_content_generation = CASE
								WHEN translation.source_content_generation = changed.content_generation - 1
								THEN changed.content_generation ELSE translation.source_content_generation END,
							properties = CASE WHEN patch.localized ? translation.language
								THEN (translation.properties - 'images') ||
									jsonb_build_object('localizedArtwork', patch.localized -> translation.language)
								ELSE translation.properties END
						FROM patch LEFT JOIN changed ON changed.id = patch.id
						WHERE translation.entity_id = patch.id
							AND (translation.source_content_generation = changed.content_generation - 1
								OR patch.localized ? translation.language)
					)
					SELECT count(*)::int AS count FROM changed
				`,
							"objects",
						),
					);
					if (updated === undefined) {
						return yield* Effect.die(
							new Error(
								"Media artwork migration could not read its update count. Keep the database and report this migration defect.",
							),
						);
					}
					count += updated.count;
				}

				yield* session.run((db) => db.execute(sql.raw(enableOccursAtSql)));
				yield* session.run((db) =>
					db.execute(sql`
				UPDATE "entity_translation" translation
				SET properties = (translation.properties - 'images') ||
					CASE WHEN jsonb_typeof(translation.properties -> 'images' -> 0) = 'object'
						THEN jsonb_build_object('localizedArtwork', translation.properties -> 'images' -> 0)
						ELSE '{}'::jsonb END
				FROM "entity" entity
				JOIN "plugin" owner ON owner.id = entity.entity_schema_plugin_id
				WHERE translation.entity_id = entity.id AND owner.package_id = ${PLUGIN_PACKAGE_ID}
					AND owner.owner_user_id IS NULL AND translation.properties ? 'images'
			`),
				);
				return yield* session
					.run((db) =>
						db.execute(sql`
				INSERT INTO "migration_report" (phase, level, message, count)
				VALUES (${phase}, 'info', 'provider artwork lists updated', ${count})
			`),
					)
					.pipe(Effect.asVoid);
			}),
		);
	}),
).pipe(Layer.provide(ProviderAssetRepository.layer));
