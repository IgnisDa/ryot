import { buildCaptureLegacyDescriptionsSql } from "./description-normalization";
import type { QualifiedSchema } from "./migration-resolution";
import { buildReportSql, quoteNullableSqlString, quoteSqlString } from "./shared";

type LegacyEpisodicSubEntityMigrationInput = {
	showSeasonEntitySchema: QualifiedSchema;
	showEpisodeEntitySchema: QualifiedSchema;
	podcastEpisodeEntitySchema: QualifiedSchema;
	showToSeasonRelationshipSchema: QualifiedSchema;
	seasonToEpisodeRelationshipSchema: QualifiedSchema;
	podcastToEpisodeRelationshipSchema: QualifiedSchema;
};

// TMDB children of a populated show are never rewritten by V2 until a refresh, which diffs them
// against V2 output, so they carry the single original-size image TMDB population writes.
const buildV2ImageSql = (valueSql: string, hasV2ImagesSql: string, purpose: "cover" | "still") =>
	`CASE
		WHEN ${hasV2ImagesSql} AND jsonb_typeof(${valueSql} -> 'poster_images') = 'array'
			AND jsonb_array_length(${valueSql} -> 'poster_images') > 0
		THEN jsonb_build_array(jsonb_build_object(
			'type', 'remote', 'url', ${valueSql} -> 'poster_images' ->> 0, 'purpose', '${purpose}'
		))
	END`;

const showSeasonEntityIdSql = `CASE
			WHEN m.provider_id IS NOT NULL
			THEN md5('legacy-show-season:' || m.provider_id || ':' || (season.value ->> 'id'))
			ELSE md5('legacy-custom-show-season:' || m.id || ':' || (season.value ->> 'id'))
		END`;

const showSeasonsFromSql = `FROM "metadata" legacy_metadata
	INNER JOIN "entity" m ON m.id = legacy_metadata.id
	CROSS JOIN LATERAL jsonb_array_elements(
		CASE
			WHEN jsonb_typeof(legacy_metadata.show_specifics -> 'seasons') = 'array'
			THEN legacy_metadata.show_specifics -> 'seasons'
			ELSE '[]'::jsonb
		END
	) AS season(value)`;

const showSeasonsWhereSql = (pluginId: null | string) => `WHERE m.entity_schema_slug = 'show'
	  AND m.entity_schema_plugin_id IS NOT DISTINCT FROM ${quoteNullableSqlString(pluginId)}
	  AND NULLIF(season.value ->> 'id', '') IS NOT NULL
	  AND (season.value ->> 'season_number') ~ '^[0-9]+$'`;

// The occurs-at trigger looks its declaration up per row, so the phase disables it and resolves the
// declaration once per statement.
const occursAtSql = (schema: QualifiedSchema, properties: string) => `ryot_entity_occurs_at(
			(
				SELECT declared.occurs_at_properties
				FROM "plugin" owner
				INNER JOIN "definition_entity_schema" declared
					ON declared.plugin_revision_id = owner.active_revision_id
					AND declared.slug = ${quoteSqlString(schema.slug)}
				WHERE owner.id = ${quoteNullableSqlString(schema.pluginId)}
			),
			${properties}
		)`;

export const buildLegacyEpisodicSubEntityMigrationSql = (
	input: LegacyEpisodicSubEntityMigrationInput,
) => `
DO $$
DECLARE
	show_seasons_inserted int;
	show_episodes_inserted int;
	podcast_episodes_inserted int;
	show_season_relationships_inserted int;
	show_episode_relationships_inserted int;
	podcast_episode_relationships_inserted int;
	index_entry record;
	index_definitions text[] := ARRAY[]::text[];
	index_definition text;
	started_at timestamptz := clock_timestamp();
BEGIN
	CREATE TEMP TABLE _legacy_show_seasons ON COMMIT DROP AS
	SELECT
		m.id AS parent_entity_id,
		m.provider_id,
		m.user_id,
		season.value - 'episodes' AS value,
		CASE WHEN m.provider_id IS NOT NULL THEN season.value ->> 'id' END AS external_id,
		CASE WHEN m.provider_id IS NOT NULL THEN m.external_id END AS parent_external_id,
		m.populated_at AS parent_populated_at,
		legacy_metadata.source = 'tmdb' AS has_v2_images,
		legacy_metadata.source::text AS legacy_source,
		legacy_metadata.source_url AS legacy_source_url,
		(season.value ->> 'season_number')::int AS season_number,
		-- Provider children are shared across parents by provider identity. Custom children have no
		-- provider identity, so their V1 ids only mean something within their own parent.
		${showSeasonEntityIdSql} AS entity_id,
		m.created_at,
		m.updated_at
	${showSeasonsFromSql}
	${showSeasonsWhereSql(input.showSeasonEntitySchema.pluginId)};

	CREATE INDEX ON _legacy_show_seasons (parent_entity_id, entity_id);

	CREATE TEMP TABLE _legacy_show_season_entities ON COMMIT DROP AS
	SELECT DISTINCT ON (entity_id) *
	FROM _legacy_show_seasons
	ORDER BY entity_id, updated_at DESC, parent_entity_id;

	CREATE UNIQUE INDEX ON _legacy_show_season_entities (entity_id);

	-- Parsed from the regular tables in one pass, because parallel workers cannot read temporary ones.
	CREATE TEMP TABLE _legacy_show_episodes ON COMMIT DROP AS
	SELECT
		show_episode.*,
		CASE
			WHEN show_episode.provider_id IS NOT NULL
			THEN md5('legacy-show-episode:' || show_episode.provider_id || ':' || (show_episode.value ->> 'id'))
			ELSE md5('legacy-custom-show-episode:' || show_episode.season_entity_id || ':' || (show_episode.value ->> 'id'))
		END AS entity_id
	FROM (
		SELECT
			m.id AS parent_entity_id,
			m.provider_id,
			m.user_id,
			season.value ->> 'season_number' AS season_number,
			episode.value ->> 'episode_number' AS episode_number,
			episode.value,
			CASE WHEN m.provider_id IS NOT NULL THEN m.external_id END AS parent_external_id,
			m.populated_at AS parent_populated_at,
			legacy_metadata.source = 'tmdb' AS has_v2_images,
			legacy_metadata.source::text AS legacy_source,
			legacy_metadata.source_url AS legacy_source_url,
			CASE WHEN m.provider_id IS NOT NULL THEN episode.value ->> 'id' END AS external_id,
			${showSeasonEntityIdSql} AS season_entity_id,
			m.created_at,
			m.updated_at
		${showSeasonsFromSql}
		CROSS JOIN LATERAL jsonb_array_elements(
			CASE
				WHEN jsonb_typeof(season.value -> 'episodes') = 'array'
				THEN season.value -> 'episodes'
				ELSE '[]'::jsonb
			END
		) AS episode(value)
		${showSeasonsWhereSql(input.showSeasonEntitySchema.pluginId)}
		  AND NULLIF(episode.value ->> 'id', '') IS NOT NULL
		  AND (episode.value ->> 'episode_number') ~ '^[0-9]+$'
	) show_episode;

	CREATE INDEX ON _legacy_show_episodes (season_entity_id, entity_id);

	CREATE TEMP TABLE _legacy_show_episode_entities ON COMMIT DROP AS
	SELECT DISTINCT ON (entity_id) *
	FROM _legacy_show_episodes
	ORDER BY entity_id, updated_at DESC, parent_entity_id;

	CREATE UNIQUE INDEX ON _legacy_show_episode_entities (entity_id);

	CREATE TEMP TABLE _legacy_podcast_episodes ON COMMIT DROP AS
	SELECT
		m.id AS parent_entity_id,
		m.provider_id,
		m.user_id,
		episode.value,
		CASE WHEN m.provider_id IS NOT NULL THEN episode.value ->> 'id' END AS external_id,
		CASE
			WHEN m.provider_id IS NOT NULL
			THEN md5('legacy-podcast-episode:' || m.provider_id || ':' || (episode.value ->> 'id'))
			ELSE md5('legacy-custom-podcast-episode:' || m.id || ':' || (episode.value ->> 'id'))
		END AS entity_id,
		legacy_metadata.source::text AS legacy_source,
		legacy_metadata.source_url AS legacy_source_url,
		m.created_at,
		m.updated_at
	FROM "metadata" legacy_metadata
	INNER JOIN "entity" m ON m.id = legacy_metadata.id
	CROSS JOIN LATERAL jsonb_array_elements(
		CASE
			WHEN jsonb_typeof(legacy_metadata.podcast_specifics -> 'episodes') = 'array'
			THEN legacy_metadata.podcast_specifics -> 'episodes'
			ELSE '[]'::jsonb
		END
	) AS episode(value)
	WHERE m.entity_schema_slug = 'podcast'
	  AND m.entity_schema_plugin_id IS NOT DISTINCT FROM ${quoteNullableSqlString(input.podcastEpisodeEntitySchema.pluginId)}
	  AND NULLIF(episode.value ->> 'id', '') IS NOT NULL
	  AND (episode.value ->> 'number') ~ '^[0-9]+$';

	CREATE INDEX ON _legacy_podcast_episodes (parent_entity_id, entity_id);

	CREATE TEMP TABLE _legacy_podcast_episode_entities ON COMMIT DROP AS
	SELECT DISTINCT ON (entity_id) *
	FROM _legacy_podcast_episodes
	ORDER BY entity_id, updated_at DESC, parent_entity_id;

	CREATE UNIQUE INDEX ON _legacy_podcast_episode_entities (entity_id);
	ANALYZE _legacy_show_seasons;
	ANALYZE _legacy_show_season_entities;
	ANALYZE _legacy_show_episodes;
	ANALYZE _legacy_show_episode_entities;
	ANALYZE _legacy_podcast_episodes;
	ANALYZE _legacy_podcast_episode_entities;

	IF to_regclass('pg_temp._legacy_show_episode_coordinates') IS NOT NULL THEN
		DROP TABLE _legacy_show_episode_coordinates;
	END IF;

	IF to_regclass('pg_temp._legacy_show_episode_resolution') IS NOT NULL THEN
		DROP TABLE _legacy_show_episode_resolution;
	END IF;

	-- Keeps the duplicate count that resolution filters out, so a later phase can tell a coordinate
	-- that is absent from the cached seasons apart from one that appears more than once.
	CREATE TEMP TABLE _legacy_show_episode_coordinates AS
	WITH candidates AS (
		SELECT DISTINCT
			parent_entity_id,
			season_number,
			episode_number,
			entity_id,
			${quoteSqlString(input.showEpisodeEntitySchema.slug)} AS entity_schema_slug
		FROM _legacy_show_episodes
	)
	SELECT
		parent_entity_id,
		season_number,
		episode_number,
		count(*)::int AS candidate_count,
		min(entity_id) AS entity_id,
		min(entity_schema_slug) AS entity_schema_slug
	FROM candidates
	GROUP BY parent_entity_id, season_number, episode_number;

	CREATE UNIQUE INDEX ON _legacy_show_episode_coordinates (
		parent_entity_id,
		season_number,
		episode_number
	);

	CREATE TEMP TABLE _legacy_show_episode_resolution AS
	SELECT parent_entity_id, season_number, episode_number, entity_id, entity_schema_slug
	FROM _legacy_show_episode_coordinates
	WHERE candidate_count = 1;

	CREATE UNIQUE INDEX ON _legacy_show_episode_resolution (
		parent_entity_id,
		season_number,
		episode_number
	);

	IF to_regclass('pg_temp._legacy_podcast_episode_coordinates') IS NOT NULL THEN
		DROP TABLE _legacy_podcast_episode_coordinates;
	END IF;

	IF to_regclass('pg_temp._legacy_podcast_episode_resolution') IS NOT NULL THEN
		DROP TABLE _legacy_podcast_episode_resolution;
	END IF;

	CREATE TEMP TABLE _legacy_podcast_episode_coordinates AS
	WITH candidates AS (
		SELECT DISTINCT
			parent_entity_id,
			value ->> 'number' AS episode_number,
			entity_id,
			${quoteSqlString(input.podcastEpisodeEntitySchema.slug)} AS entity_schema_slug
		FROM _legacy_podcast_episodes
	)
	SELECT
		parent_entity_id,
		episode_number,
		count(*)::int AS candidate_count,
		min(entity_id) AS entity_id,
		min(entity_schema_slug) AS entity_schema_slug
	FROM candidates
	GROUP BY parent_entity_id, episode_number;

	CREATE UNIQUE INDEX ON _legacy_podcast_episode_coordinates (
		parent_entity_id,
		episode_number
	);

	CREATE TEMP TABLE _legacy_podcast_episode_resolution AS
	SELECT parent_entity_id, episode_number, entity_id, entity_schema_slug
	FROM _legacy_podcast_episode_coordinates
	WHERE candidate_count = 1;

	CREATE UNIQUE INDEX ON _legacy_podcast_episode_resolution (
		parent_entity_id,
		episode_number
	);

	IF to_regclass('pg_temp._legacy_episodic_inventory') IS NOT NULL THEN
		DROP TABLE _legacy_episodic_inventory;
	END IF;

	-- What the cached provider metadata actually holds for each parent, as prose an operator can
	-- read directly in a report. The legacy tables it derives from are dropped after the migration.
	CREATE TEMP TABLE _legacy_episodic_inventory AS
	SELECT
		parent_entity_id,
		'seasons ' || string_agg(season_number, ', ' ORDER BY season_number::int) AS available_summary
	FROM (
		SELECT DISTINCT parent_entity_id, season_number FROM _legacy_show_episode_coordinates
	) distinct_seasons
	GROUP BY parent_entity_id
	UNION ALL
	SELECT
		parent_entity_id,
		'episodes ' || min(episode_number::int)::text || '-' || max(episode_number::int)::text
	FROM _legacy_podcast_episode_coordinates
	GROUP BY parent_entity_id;

	CREATE UNIQUE INDEX ON _legacy_episodic_inventory (parent_entity_id);

	ANALYZE _legacy_show_episode_coordinates;
	ANALYZE _legacy_podcast_episode_coordinates;
	ANALYZE _legacy_show_episode_resolution;
	ANALYZE _legacy_podcast_episode_resolution;
	ANALYZE _legacy_episodic_inventory;

	-- The inserts below skip existing rows themselves, and their sources are distinct by identity, so a
	-- duplicate still aborts the phase when its unique index is rebuilt before commit.
	FOR index_entry IN
		SELECT index_class.indexrelid::regclass AS relation, pg_get_indexdef(index_class.indexrelid) AS definition
		FROM pg_index index_class
		WHERE index_class.indrelid IN ('"entity"'::regclass, '"relationship"'::regclass)
			AND NOT index_class.indisprimary
			AND NOT EXISTS (
				SELECT 1 FROM pg_constraint constraint_entry
				WHERE constraint_entry.conindid = index_class.indexrelid
			)
	LOOP
		index_definitions := array_append(index_definitions, index_entry.definition);
		EXECUTE format('DROP INDEX %s', index_entry.relation);
	END LOOP;
	ALTER TABLE "entity" DISABLE TRIGGER "ryot_entity_occurs_at";

	INSERT INTO "entity" (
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
		"updated_at",
		"occurs_at"
	)
	SELECT staged.*, ${occursAtSql(input.showSeasonEntitySchema, "staged.properties")}
	FROM (
	SELECT
		show_seasons.entity_id,
		show_seasons.external_id,
		COALESCE(
			NULLIF(show_seasons.value ->> 'name', ''),
			'Season ' || show_seasons.season_number::text
		),
		show_seasons.created_at,
		show_seasons.parent_populated_at,
		show_seasons.user_id,
		jsonb_strip_nulls(jsonb_build_object(
			'images',               ${buildV2ImageSql("show_seasons.value", "show_seasons.has_v2_images", "cover")},
			'description',          show_seasons.value ->> 'overview',
			'releaseDate',          show_seasons.value ->> 'publish_date',
			'seasonNumber',         (show_seasons.value ->> 'season_number')::int,
			'parentShowExternalId', show_seasons.parent_external_id
		)) AS properties,
		${quoteSqlString(input.showSeasonEntitySchema.slug)},
		${quoteNullableSqlString(input.showSeasonEntitySchema.pluginId)},
		show_seasons.provider_id,
		show_seasons.updated_at
	FROM _legacy_show_season_entities show_seasons
	WHERE NOT EXISTS (
		SELECT 1
		FROM "entity" existing
		WHERE existing.user_id IS NULL
		  AND existing.external_id = show_seasons.external_id
		  AND existing.entity_schema_slug = ${quoteSqlString(input.showSeasonEntitySchema.slug)}
		  AND existing.provider_id IS NOT DISTINCT FROM show_seasons.provider_id
	)
	) staged
	ON CONFLICT ("id") DO UPDATE
		SET
			"content_generation" = entity."content_generation" + CASE
				WHEN entity."name" IS DISTINCT FROM EXCLUDED."name"
					OR entity."properties" IS DISTINCT FROM EXCLUDED."properties" THEN 1
				ELSE 0
			END,
			"name" = EXCLUDED."name",
			"properties" = EXCLUDED."properties",
			"populated_at" = EXCLUDED."populated_at",
			"updated_at" = EXCLUDED."updated_at",
			"occurs_at" = EXCLUDED."occurs_at";
	GET DIAGNOSTICS show_seasons_inserted = ROW_COUNT;

	INSERT INTO "entity" (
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
		"updated_at",
		"occurs_at"
	)
	SELECT staged.*, ${occursAtSql(input.showEpisodeEntitySchema, "staged.properties")}
	FROM (
	SELECT
		show_episodes.entity_id,
		show_episodes.external_id,
		COALESCE(
			NULLIF(show_episodes.value ->> 'name', ''),
			'Episode ' || (show_episodes.value ->> 'episode_number')
		),
		show_episodes.created_at,
		show_episodes.parent_populated_at,
		show_episodes.user_id,
		jsonb_strip_nulls(jsonb_build_object(
			'images',               ${buildV2ImageSql("show_episodes.value", "show_episodes.has_v2_images", "still")},
			'runtime',              CASE WHEN (show_episodes.value ->> 'runtime') ~ '^[0-9]+$'
				THEN (show_episodes.value ->> 'runtime')::int END,
			'description',          show_episodes.value ->> 'overview',
			'publishDate',          show_episodes.value ->> 'publish_date',
			'seasonNumber',         show_episodes.season_number::int,
			'episodeNumber',        (show_episodes.value ->> 'episode_number')::int,
			'parentShowExternalId', show_episodes.parent_external_id
		)) AS properties,
		${quoteSqlString(input.showEpisodeEntitySchema.slug)},
		${quoteNullableSqlString(input.showEpisodeEntitySchema.pluginId)},
		show_episodes.provider_id,
		show_episodes.updated_at
	FROM _legacy_show_episode_entities show_episodes
	WHERE NOT EXISTS (
		SELECT 1
		FROM "entity" existing
		WHERE existing.user_id IS NULL
		  AND existing.external_id = show_episodes.external_id
		  AND existing.entity_schema_slug = ${quoteSqlString(input.showEpisodeEntitySchema.slug)}
		  AND existing.provider_id IS NOT DISTINCT FROM show_episodes.provider_id
	)
	) staged
	ON CONFLICT ("id") DO UPDATE
		SET
			"content_generation" = entity."content_generation" + CASE
				WHEN entity."name" IS DISTINCT FROM EXCLUDED."name"
					OR entity."properties" IS DISTINCT FROM EXCLUDED."properties" THEN 1
				ELSE 0
			END,
			"name" = EXCLUDED."name",
			"properties" = EXCLUDED."properties",
			"populated_at" = EXCLUDED."populated_at",
			"updated_at" = EXCLUDED."updated_at",
			"occurs_at" = EXCLUDED."occurs_at";
	GET DIAGNOSTICS show_episodes_inserted = ROW_COUNT;

	INSERT INTO "entity" (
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
		"updated_at",
		"occurs_at"
	)
	SELECT staged.*, ${occursAtSql(input.podcastEpisodeEntitySchema, "staged.properties")}
	FROM (
	SELECT
		podcast_episodes.entity_id,
		podcast_episodes.external_id,
		COALESCE(
			NULLIF(podcast_episodes.value ->> 'title', ''),
			'Episode ' || (podcast_episodes.value ->> 'number')
		),
		podcast_episodes.created_at,
		NULL::timestamptz,
		podcast_episodes.user_id,
		jsonb_strip_nulls(jsonb_build_object(
			'runtime',       CASE WHEN (podcast_episodes.value ->> 'runtime') ~ '^[0-9]+$'
				THEN (podcast_episodes.value ->> 'runtime')::int END,
			'description',   podcast_episodes.value ->> 'overview',
			'publishDate',   podcast_episodes.value ->> 'publish_date',
			'episodeNumber', (podcast_episodes.value ->> 'number')::int
		)) AS properties,
		${quoteSqlString(input.podcastEpisodeEntitySchema.slug)},
		${quoteNullableSqlString(input.podcastEpisodeEntitySchema.pluginId)},
		podcast_episodes.provider_id,
		podcast_episodes.updated_at
	FROM _legacy_podcast_episode_entities podcast_episodes
	WHERE NOT EXISTS (
		SELECT 1
		FROM "entity" existing
		WHERE existing.user_id IS NULL
		  AND existing.external_id = podcast_episodes.external_id
		  AND existing.entity_schema_slug = ${quoteSqlString(input.podcastEpisodeEntitySchema.slug)}
		  AND existing.provider_id IS NOT DISTINCT FROM podcast_episodes.provider_id
	)
	) staged
	ON CONFLICT ("id") DO UPDATE
		SET
			"content_generation" = entity."content_generation" + CASE
				WHEN entity."name" IS DISTINCT FROM EXCLUDED."name"
					OR entity."properties" IS DISTINCT FROM EXCLUDED."properties" THEN 1
				ELSE 0
			END,
			"name" = EXCLUDED."name",
			"properties" = EXCLUDED."properties",
			"populated_at" = EXCLUDED."populated_at",
			"updated_at" = EXCLUDED."updated_at",
			"occurs_at" = EXCLUDED."occurs_at";
	GET DIAGNOSTICS podcast_episodes_inserted = ROW_COUNT;

	ALTER TABLE "entity" ENABLE TRIGGER "ryot_entity_occurs_at";
	ANALYZE "entity";

	${[
		{ value: "value", schema: input.showSeasonEntitySchema, table: "_legacy_show_season_entities" },
		{
			value: "value",
			schema: input.showEpisodeEntitySchema,
			table: "_legacy_show_episode_entities",
		},
		{
			value: "value",
			schema: input.podcastEpisodeEntitySchema,
			table: "_legacy_podcast_episode_entities",
		},
	]
		.map(({ table, value, schema }) =>
			buildCaptureLegacyDescriptionsSql(`
		SELECT child.entity_id AS "entityId", child.${value} ->> 'overview' AS "description",
			child.legacy_source AS "source", child.legacy_source_url AS "baseUrl"
		FROM ${table} child
		INNER JOIN "entity" entity ON entity.id = child.entity_id
			AND entity.entity_schema_slug = ${quoteSqlString(schema.slug)}
			AND entity.entity_schema_plugin_id IS NOT DISTINCT FROM ${quoteNullableSqlString(schema.pluginId)}
			AND entity.provider_id IS NOT DISTINCT FROM child.provider_id
			AND entity.external_id IS NOT DISTINCT FROM child.external_id
			AND entity.user_id IS NOT DISTINCT FROM child.user_id
		WHERE entity.properties ? 'description'
	`),
		)
		.join("\n")}

	INSERT INTO "relationship" (
		"id",
		"source_entity_id",
		"target_entity_id",
		"relationship_schema_slug",
		"relationship_schema_plugin_id",
		"properties",
		"user_id",
		"created_at"
	)
	SELECT
		gen_random_uuid()::text,
		show_seasons.parent_entity_id,
		show_seasons.entity_id,
		${quoteSqlString(input.showToSeasonRelationshipSchema.slug)},
		${quoteNullableSqlString(input.showToSeasonRelationshipSchema.pluginId)},
		'{}'::jsonb,
		show_seasons.user_id,
		NOW()
	FROM (
		SELECT DISTINCT parent_entity_id, entity_id, user_id
		FROM _legacy_show_seasons
	) show_seasons
	WHERE NOT EXISTS (
		SELECT 1 FROM "relationship" existing
		WHERE existing."key" IS NULL
			AND existing.source_entity_id = show_seasons.parent_entity_id
			AND existing.target_entity_id = show_seasons.entity_id
			AND existing.relationship_schema_slug = ${quoteSqlString(input.showToSeasonRelationshipSchema.slug)}
			AND existing.relationship_schema_plugin_id IS NOT DISTINCT FROM ${quoteNullableSqlString(input.showToSeasonRelationshipSchema.pluginId)}
			AND existing.user_id IS NOT DISTINCT FROM show_seasons.user_id
	);
	GET DIAGNOSTICS show_season_relationships_inserted = ROW_COUNT;

	INSERT INTO "relationship" (
		"id",
		"source_entity_id",
		"target_entity_id",
		"relationship_schema_slug",
		"relationship_schema_plugin_id",
		"properties",
		"user_id",
		"created_at"
	)
	SELECT
		gen_random_uuid()::text,
		show_episodes.season_entity_id,
		show_episodes.entity_id,
		${quoteSqlString(input.seasonToEpisodeRelationshipSchema.slug)},
		${quoteNullableSqlString(input.seasonToEpisodeRelationshipSchema.pluginId)},
		'{}'::jsonb,
		show_episodes.user_id,
		NOW()
	FROM (
		SELECT DISTINCT season_entity_id, entity_id, user_id
		FROM _legacy_show_episodes
	) show_episodes
	WHERE NOT EXISTS (
		SELECT 1 FROM "relationship" existing
		WHERE existing."key" IS NULL
			AND existing.source_entity_id = show_episodes.season_entity_id
			AND existing.target_entity_id = show_episodes.entity_id
			AND existing.relationship_schema_slug = ${quoteSqlString(input.seasonToEpisodeRelationshipSchema.slug)}
			AND existing.relationship_schema_plugin_id IS NOT DISTINCT FROM ${quoteNullableSqlString(input.seasonToEpisodeRelationshipSchema.pluginId)}
			AND existing.user_id IS NOT DISTINCT FROM show_episodes.user_id
	);
	GET DIAGNOSTICS show_episode_relationships_inserted = ROW_COUNT;

	INSERT INTO "relationship" (
		"id",
		"source_entity_id",
		"target_entity_id",
		"relationship_schema_slug",
		"relationship_schema_plugin_id",
		"properties",
		"user_id",
		"created_at"
	)
	SELECT
		gen_random_uuid()::text,
		podcast_episodes.parent_entity_id,
		podcast_episodes.entity_id,
		${quoteSqlString(input.podcastToEpisodeRelationshipSchema.slug)},
		${quoteNullableSqlString(input.podcastToEpisodeRelationshipSchema.pluginId)},
		'{}'::jsonb,
		podcast_episodes.user_id,
		NOW()
	FROM (
		SELECT DISTINCT parent_entity_id, entity_id, user_id
		FROM _legacy_podcast_episodes
	) podcast_episodes
	WHERE NOT EXISTS (
		SELECT 1 FROM "relationship" existing
		WHERE existing."key" IS NULL
			AND existing.source_entity_id = podcast_episodes.parent_entity_id
			AND existing.target_entity_id = podcast_episodes.entity_id
			AND existing.relationship_schema_slug = ${quoteSqlString(input.podcastToEpisodeRelationshipSchema.slug)}
			AND existing.relationship_schema_plugin_id IS NOT DISTINCT FROM ${quoteNullableSqlString(input.podcastToEpisodeRelationshipSchema.pluginId)}
			AND existing.user_id IS NOT DISTINCT FROM podcast_episodes.user_id
	);
	GET DIAGNOSTICS podcast_episode_relationships_inserted = ROW_COUNT;

	FOREACH index_definition IN ARRAY index_definitions LOOP
		EXECUTE index_definition;
	END LOOP;

	${buildReportSql("legacy episodic sub-entities", [
		{ count: "show_seasons_inserted", message: "show seasons migrated" },
		{ count: "show_episodes_inserted", message: "show episodes migrated" },
		{ count: "podcast_episodes_inserted", message: "podcast episodes migrated" },
		{ count: "show_season_relationships_inserted", message: "show-season relationships migrated" },
		{
			count: "show_episode_relationships_inserted",
			message: "show-episode relationships migrated",
		},
		{
			count: "podcast_episode_relationships_inserted",
			message: "podcast-episode relationships migrated",
		},
	])}
END $$;
`;
