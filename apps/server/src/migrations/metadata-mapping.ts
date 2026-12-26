import { DatabaseSession } from "@ryot-io/kernel-backend/platform/db/session";
import { sql } from "drizzle-orm";
import { Effect } from "effect";

import { buildCaptureLegacyDescriptionsSql } from "./description-normalization";
import { buildLegacyUnlinkedCreatorsSql } from "./legacy-credit-roles";
import { metadataMigrationTargets } from "./metadata-mapping-targets";
import {
	buildAbortOnRowsSql,
	buildLotEntityTargetValuesSql,
	buildReportSql,
	type ResolvedLotEntityMigrationTarget,
} from "./shared";
import { authoredItemOutcomes } from "./upgrade-outcomes";

const metadataMigrationTargetValuesSql = sql.join(
	metadataMigrationTargets.map(
		(target) =>
			sql`(${target.lot}, ${target.source}, ${target.entitySchemaSlug}, ${target.providerSlug})`,
	),
	sql`, `,
);

const buildLegacyImageArraySql = (tableAlias: string) => `(
	COALESCE(
		(
			SELECT jsonb_agg(
				jsonb_build_object('type', 'remote', 'url', remote_image, 'purpose', 'cover')
				ORDER BY ordinality
			)
			FROM jsonb_array_elements_text(COALESCE(${tableAlias}.assets -> 'remote_images', '[]'::jsonb))
				WITH ORDINALITY AS remote(remote_image, ordinality)
		),
		'[]'::jsonb
	)
	||
	COALESCE(
		(
			SELECT jsonb_agg(
				jsonb_build_object('type', 's3', 'key', s3_image, 'purpose', 'cover')
				ORDER BY ordinality
			)
			FROM jsonb_array_elements_text(COALESCE(${tableAlias}.assets -> 's3_images', '[]'::jsonb))
				WITH ORDINALITY AS s3(s3_image, ordinality)
		),
		'[]'::jsonb
	)
)`;

const buildMetadataCommonPropertiesSql = () => `
COALESCE(
	jsonb_strip_nulls(jsonb_build_object(
		'images', ${buildLegacyImageArraySql("metadata")},
		'publishYear', metadata.publish_year,
		'sexualContent', metadata.is_nsfw,
		'publishDate', to_char(metadata.publish_date, 'YYYY-MM-DD'),
		'sourceUrl', metadata.source_url,
		'description', metadata.description,
		'providerRating', round((metadata.provider_rating * CASE
			WHEN (metadata.lot, metadata.source) IN (
				('audio_book', 'audible'),
				('book', 'google_books'),
				('book', 'hardcover'),
				('book', 'openlibrary')
			) THEN 20
			WHEN (metadata.lot, metadata.source) IN (
				('anime', 'myanimelist'),
				('manga', 'myanimelist'),
				('manga', 'manga_updates')
			) THEN 10
			ELSE 1
		END)::numeric, 2),
		'productionStatus', metadata.production_status
	)),
	'{}'::jsonb
)
`;

// video_game `time_to_beat` is in seconds (IGDB) and converted to minutes; visual_novel `length`
// is already minutes (VNDB). Other branches are straight snake_case → camelCase renames.
const buildMetadataLotSpecificPropertiesSql = () => `
COALESCE(jsonb_strip_nulls(
	CASE
		WHEN metadata.lot = 'show' THEN jsonb_build_object(
			'totalSeasons', COALESCE((
				SELECT count(*)::int
				FROM jsonb_array_elements(
					CASE
						WHEN jsonb_typeof(metadata.show_specifics -> 'seasons') = 'array'
						THEN metadata.show_specifics -> 'seasons'
						ELSE '[]'::jsonb
					END
				) AS season(value)
				WHERE (season.value ->> 'season_number') ~ '^[0-9]+$'
			), 0),
			'totalEpisodes', COALESCE((
				SELECT count(*)::int
				FROM jsonb_array_elements(
					CASE
						WHEN jsonb_typeof(metadata.show_specifics -> 'seasons') = 'array'
						THEN metadata.show_specifics -> 'seasons'
						ELSE '[]'::jsonb
					END
				) AS season(value)
				CROSS JOIN LATERAL jsonb_array_elements(
					CASE
						WHEN jsonb_typeof(season.value -> 'episodes') = 'array'
						THEN season.value -> 'episodes'
						ELSE '[]'::jsonb
					END
				) AS episode(value)
				WHERE (episode.value ->> 'episode_number') ~ '^[0-9]+$'
			), 0)
		)
		WHEN metadata.lot = 'anime' THEN jsonb_build_object(
			'episodes', NULLIF((metadata.anime_specifics ->> 'episodes')::int, 0),
			'airingSchedule', (
				SELECT jsonb_agg(
					jsonb_build_object(
						'episode', (schedule.value ->> 'episode')::int,
						'airingAt', to_char(
							(schedule.value ->> 'airing_at')::timestamp,
							'YYYY-MM-DD"T"HH24:MI:SS"Z"'
						)
					)
					ORDER BY (schedule.value ->> 'episode')::int
				)
				FROM jsonb_array_elements(
					CASE
						WHEN jsonb_typeof(metadata.anime_specifics -> 'airing_schedule') = 'array'
						THEN metadata.anime_specifics -> 'airing_schedule'
						ELSE '[]'::jsonb
					END
				) AS schedule(value)
			)
		)
		WHEN metadata.lot = 'manga' THEN jsonb_build_object(
			'volumes',  NULLIF((metadata.manga_specifics ->> 'volumes')::int, 0),
			'chapters', NULLIF(NULLIF(metadata.manga_specifics ->> 'chapters', '')::float8, 0)
		)
		WHEN metadata.lot = 'podcast' THEN jsonb_build_object(
			'totalEpisodes',    (metadata.podcast_specifics ->> 'total_episodes')::int,
			'unlinkedCreators', ${buildLegacyUnlinkedCreatorsSql("metadata.free_creators")}
		)
		WHEN metadata.lot = 'audio_book' THEN jsonb_build_object(
			'runtime',          NULLIF((metadata.audio_book_specifics ->> 'runtime')::int, 0),
			'unlinkedCreators', ${buildLegacyUnlinkedCreatorsSql("metadata.free_creators")}
		)
		WHEN metadata.lot = 'book' THEN jsonb_build_object(
			'pages',            NULLIF((metadata.book_specifics ->> 'pages')::int, 0),
			'isCompilation',    (metadata.book_specifics ->> 'is_compilation')::boolean,
			'unlinkedCreators', ${buildLegacyUnlinkedCreatorsSql("metadata.free_creators")}
		)
		WHEN metadata.lot = 'movie' THEN jsonb_build_object(
			'runtime', NULLIF((metadata.movie_specifics ->> 'runtime')::int, 0)
		)
		WHEN metadata.lot = 'music' THEN jsonb_build_object(
			'duration',         (metadata.music_specifics ->> 'duration')::int,
			'byVariousArtists', (metadata.music_specifics ->> 'by_various_artists')::boolean
		)
		WHEN metadata.lot = 'video_game' THEN jsonb_build_object(
			'timeToBeat', CASE
				WHEN metadata.video_game_specifics -> 'time_to_beat' IS NOT NULL
				THEN jsonb_build_object(
					'mainStory',     ROUND((metadata.video_game_specifics -> 'time_to_beat' ->> 'hastily')::float8 / 60)::int,
					'mainAndExtras', ROUND((metadata.video_game_specifics -> 'time_to_beat' ->> 'normally')::float8 / 60)::int,
					'completionist', ROUND((metadata.video_game_specifics -> 'time_to_beat' ->> 'completely')::float8 / 60)::int
				)
				ELSE NULL
			END,
			'platformReleases', COALESCE(
				(
					SELECT jsonb_agg(
						jsonb_strip_nulls(jsonb_build_object(
							'name',          pr ->> 'name',
							'releaseDate',   pr ->> 'release_date',
							'releaseRegion', pr ->> 'release_region'
						))
					)
					FROM jsonb_array_elements(
						COALESCE(metadata.video_game_specifics -> 'platform_releases', '[]'::jsonb)
					) AS pr
				),
				'[]'::jsonb
			)
		)
		WHEN metadata.lot = 'visual_novel' THEN jsonb_build_object(
			'lengthMinutes', (metadata.visual_novel_specifics ->> 'length')::int
		)
		WHEN metadata.lot = 'comic_book' THEN jsonb_build_object(
			'pages', NULLIF((metadata.comic_book_specifics ->> 'page_count')::int, 0)
		)
	END
), '{}'::jsonb)
`;

const buildMetadataPropertiesSql = () => `
(
	${buildMetadataCommonPropertiesSql()}
	||
	${buildMetadataLotSpecificPropertiesSql()}
)
`;

// Lot specifics, not V1's `is_partial`, mark fetched rows. See README "Populated gate".
export const buildPopulatedMetadataIdsSql = () => `
DO $$
DECLARE
	rows_inserted int;
	started_at timestamptz := clock_timestamp();
BEGIN
	IF to_regclass('pg_temp._populated_metadata_ids') IS NOT NULL THEN
		RETURN;
	END IF;

	CREATE TEMP TABLE _populated_metadata_ids (id text PRIMARY KEY);

	INSERT INTO _populated_metadata_ids (id)
	SELECT metadata.id::text
	FROM "metadata" metadata
	WHERE metadata.source <> 'custom'
		AND EXISTS (SELECT 1 FROM _referenced_global_entity_ids r WHERE r.id = metadata.id::text)
		AND CASE metadata.lot
			WHEN 'anime' THEN metadata.anime_specifics IS NOT NULL
			WHEN 'audio_book' THEN metadata.audio_book_specifics IS NOT NULL
			WHEN 'book' THEN metadata.book_specifics IS NOT NULL
			WHEN 'comic_book' THEN metadata.comic_book_specifics IS NOT NULL
			WHEN 'manga' THEN metadata.manga_specifics IS NOT NULL
			WHEN 'movie' THEN metadata.movie_specifics IS NOT NULL
			WHEN 'music' THEN metadata.music_specifics IS NOT NULL
			WHEN 'show' THEN metadata.source = 'tmdb' AND metadata.show_specifics IS NOT NULL
			WHEN 'video_game' THEN metadata.video_game_specifics IS NOT NULL
			WHEN 'visual_novel' THEN metadata.visual_novel_specifics IS NOT NULL
			ELSE FALSE
		END
		AND NOT EXISTS (
			SELECT 1
			FROM "collection_to_entity" cte
			INNER JOIN "collection" coll ON coll.id = cte.collection_id AND coll.name = 'Monitoring'
			WHERE cte.entity_id = metadata.id
		);

	GET DIAGNOSTICS rows_inserted = ROW_COUNT;
	ANALYZE _populated_metadata_ids;

	INSERT INTO _referenced_global_entity_ids (id)
	SELECT m2p.person_id::text
	FROM "metadata_to_person" m2p
	INNER JOIN _populated_metadata_ids p ON p.id = m2p.metadata_id::text
	UNION
	SELECT m2mg.metadata_group_id::text
	FROM "metadata_to_metadata_group" m2mg
	INNER JOIN _populated_metadata_ids p ON p.id = m2mg.metadata_id::text
	ON CONFLICT DO NOTHING;

	ANALYZE _referenced_global_entity_ids;

	${buildReportSql("populated metadata ids", [{ count: "rows_inserted", message: "provider row(s) migrate populated" }])}
END $$;
`;

export const buildMetadataMigrationSql = (targets: ResolvedLotEntityMigrationTarget[]) => `
DO $$
DECLARE
	batch_size constant int := 10000;
	batch_rows_inserted int;
	cursor_id text := '';
	next_cursor_id text;
	rows_inserted int := 0;
	started_at timestamptz := clock_timestamp();
BEGIN
	LOOP
		WITH metadata_targets (lot, source, entity_schema_slug, entity_schema_plugin_id, provider_id) AS (
			VALUES ${buildLotEntityTargetValuesSql(targets)}
		), batch AS (
			SELECT metadata.id::text AS id
			FROM metadata
			INNER JOIN metadata_targets ON metadata_targets.lot = metadata.lot AND metadata_targets.source = metadata.source
			WHERE metadata.id::text > cursor_id
				AND (
					metadata_targets.provider_id IS NULL
					OR EXISTS (SELECT 1 FROM _referenced_global_entity_ids r WHERE r.id = metadata.id::text)
				)
			ORDER BY metadata.id::text
			LIMIT batch_size
		)
		SELECT MAX(batch.id) INTO next_cursor_id FROM batch;

		EXIT WHEN next_cursor_id IS NULL;

		WITH metadata_targets (lot, source, entity_schema_slug, entity_schema_plugin_id, provider_id) AS (
			VALUES ${buildLotEntityTargetValuesSql(targets)}
		)
		INSERT INTO entity (
			"id",
			"external_id",
			"name",
			"created_at",
			"populated_at",
			"user_id",
			"properties",
			"entity_schema_slug",
			"entity_schema_plugin_id",
			"provider_id",
			"updated_at"
		)
		SELECT
			metadata.id,
			metadata.identifier,
			metadata.title,
			metadata.created_on,
			CASE WHEN populated.id IS NOT NULL THEN metadata.last_updated_on END,
			metadata.created_by_user_id,
			CASE
				WHEN metadata_targets.provider_id IS NULL OR populated.id IS NOT NULL
				THEN ${buildMetadataPropertiesSql()}
				ELSE '{}'::jsonb
			END,
			metadata_targets.entity_schema_slug,
			metadata_targets.entity_schema_plugin_id,
			metadata_targets.provider_id,
			metadata.last_updated_on
		FROM metadata
		INNER JOIN metadata_targets ON metadata_targets.lot = metadata.lot AND metadata_targets.source = metadata.source
		LEFT JOIN _populated_metadata_ids populated ON populated.id = metadata.id::text
		WHERE metadata.id::text > cursor_id AND metadata.id::text <= next_cursor_id
			AND (
				metadata_targets.provider_id IS NULL
				OR EXISTS (SELECT 1 FROM _referenced_global_entity_ids r WHERE r.id = metadata.id::text)
			)
		ON CONFLICT ("id") DO UPDATE
			SET
				"content_generation" = entity."content_generation" + CASE
					WHEN entity."properties" = '{}'::jsonb
						AND entity."properties" IS DISTINCT FROM EXCLUDED."properties" THEN 1
					ELSE 0
				END,
				"properties" = CASE
					WHEN entity."properties" = '{}'::jsonb THEN EXCLUDED."properties"
					ELSE entity."properties"
				END,
				"populated_at" = CASE
					WHEN entity."properties" = '{}'::jsonb THEN EXCLUDED."populated_at"
					ELSE entity."populated_at"
				END,
				"user_id" = COALESCE(entity."user_id", EXCLUDED."user_id")
			WHERE entity."properties" = '{}'::jsonb OR entity."user_id" IS NULL;
		GET DIAGNOSTICS batch_rows_inserted = ROW_COUNT;

		${buildCaptureLegacyDescriptionsSql(`
			WITH metadata_targets (lot, source, entity_schema_slug, entity_schema_plugin_id, provider_id) AS (
				VALUES ${buildLotEntityTargetValuesSql(targets)}
			)
			SELECT metadata.id::text AS "entityId", metadata.description AS "description",
				metadata.source::text AS "source", metadata.source_url AS "baseUrl"
			FROM "metadata" metadata
			INNER JOIN metadata_targets target ON target.lot = metadata.lot AND target.source = metadata.source
			INNER JOIN "entity" entity ON entity.id = metadata.id
				AND entity.entity_schema_slug = target.entity_schema_slug
				AND entity.entity_schema_plugin_id IS NOT DISTINCT FROM target.entity_schema_plugin_id
				AND entity.provider_id IS NOT DISTINCT FROM target.provider_id
				AND entity.external_id IS NOT DISTINCT FROM metadata.identifier
				AND entity.user_id IS NOT DISTINCT FROM metadata.created_by_user_id
			WHERE metadata.id::text > cursor_id AND metadata.id::text <= next_cursor_id
				AND (target.provider_id IS NULL OR EXISTS (
					SELECT 1 FROM _populated_metadata_ids populated WHERE populated.id = metadata.id::text
				))
				AND entity.properties ? 'description'
		`)}

		rows_inserted := rows_inserted + batch_rows_inserted;
		cursor_id := next_cursor_id;
	END LOOP;

	${authoredItemOutcomes("metadata")}
	${buildReportSql("metadata -> entity", [{ count: "rows_inserted", message: "row(s) migrated total" }])}
END $$;
`;

// Provider media suggestions (rebuilt by V2 on population) are not migrated; this guard fails
// loudly if a user-authored suggestion is found. See "Slim Migration Strategy" in AGENTS.md.
export const buildMetadataToMetadataRelationshipMigrationSql = () => `
DO $$
DECLARE
	user_authored_rows int := 0;
	user_authored_sample text;
	started_at timestamptz := clock_timestamp();
BEGIN
	${buildAbortOnRowsSql({
		countVariable: "user_authored_rows",
		sampleVariable: "user_authored_sample",
		source: `
			SELECT src.title || ' -> ' || tgt.title AS label
			FROM "metadata_to_metadata" m2m
			INNER JOIN "metadata" src ON src.id = m2m.from_metadata_id
			INNER JOIN "metadata" tgt ON tgt.id = m2m.to_metadata_id
			WHERE src.created_by_user_id IS NOT NULL OR tgt.created_by_user_id IS NOT NULL
		`,
		message:
			"metadata_to_metadata -> relationship: % suggestion link(s) touch media a user created: %. Suggestion links are normally dropped because V2 rebuilds them when it populates provider data, but rebuilding cannot recreate links to user-authored media, so dropping these would lose data. Keep the dump and report it; this migration needs a rule for user-authored suggestions before it can run on this data.",
	})}

	${buildReportSql("metadata_to_metadata -> relationship", [{ message: "skipped (provider-reconstructed on population)" }])}
END $$;
`;

export const getUnsupportedMetadataSources = Effect.gen(function* () {
	const session = yield* DatabaseSession;
	const result = yield* session.run((database) =>
		database.execute<{ lot: string; source: string }>(
			sql`
			WITH metadata_targets (lot, source, entity_schema_slug, provider_slug) AS (
				VALUES ${metadataMigrationTargetValuesSql}
			)
			SELECT DISTINCT
				metadata.lot AS lot,
				metadata.source AS source
			FROM metadata
			LEFT JOIN metadata_targets ON metadata_targets.lot = metadata.lot AND metadata_targets.source = metadata.source
			WHERE metadata_targets.lot IS NULL
			ORDER BY metadata.lot, metadata.source
		`,
			"objects",
		),
	);

	return result;
});
