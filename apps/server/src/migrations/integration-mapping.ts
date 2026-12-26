import { Effect, Schema } from "effect";
import type * as SqlConnection from "effect/sql/SqlConnection";

import {
	buildAnomalyReportSql,
	buildReportDetailSql,
	buildReportSql,
	buildRequireLegacyTableSql,
	quoteSqlString,
	trimSql,
} from "./shared";

const legacyProviderSpecificsSql = (alias: string) => `CASE ${alias}.provider
	WHEN 'audiobookshelf' THEN jsonb_build_object('kind', 'audiobookshelf', 'syncCopies', COALESCE(${alias}.sync_to_owned_collection, false), 'baseUrl', ${alias}.provider_specifics->>'audiobookshelf_base_url', 'token', ${alias}.provider_specifics->>'audiobookshelf_token')
	WHEN 'komga' THEN jsonb_build_object('kind', 'komga', 'syncCopies', COALESCE(${alias}.sync_to_owned_collection, false), 'baseUrl', ${alias}.provider_specifics->>'komga_base_url', 'apiKey', ${alias}.provider_specifics->>'komga_api_key')
	WHEN 'plex_yank' THEN jsonb_build_object('kind', 'plex_yank', 'syncCopies', COALESCE(${alias}.sync_to_owned_collection, false), 'baseUrl', ${alias}.provider_specifics->>'plex_yank_base_url', 'token', ${alias}.provider_specifics->>'plex_yank_token')
	WHEN 'youtube_music' THEN jsonb_build_object('kind', 'youtube', 'syncMusic', true, 'syncVideos', true, 'countShorts', true, 'timezone', ${alias}.provider_specifics->>'youtube_music_timezone', 'authCookie', ${alias}.provider_specifics->>'youtube_music_auth_cookie')
	WHEN 'kodi' THEN jsonb_build_object('kind', 'kodi')
	WHEN 'emby' THEN jsonb_build_object('kind', 'emby')
	WHEN 'plex_sink' THEN jsonb_build_object('kind', 'plex_sink') || (CASE WHEN ${alias}.provider_specifics->>'plex_sink_username' IS NOT NULL THEN jsonb_build_object('username', ${alias}.provider_specifics->>'plex_sink_username') ELSE '{}'::jsonb END)
	WHEN 'jellyfin_sink' THEN jsonb_build_object('kind', 'jellyfin_sink') || (CASE WHEN ${alias}.provider_specifics->>'jellyfin_sink_username' IS NOT NULL THEN jsonb_build_object('username', ${alias}.provider_specifics->>'jellyfin_sink_username') ELSE '{}'::jsonb END) || (CASE WHEN ${alias}.provider_specifics->>'jellyfin_sink_metadata_provider' IS NOT NULL THEN jsonb_build_object('metadataProvider', lower(${alias}.provider_specifics->>'jellyfin_sink_metadata_provider')) ELSE '{}'::jsonb END)
	WHEN 'radarr' THEN jsonb_build_object('kind', 'radarr', 'baseUrl', ${alias}.provider_specifics->>'radarr_base_url', 'apiKey', ${alias}.provider_specifics->>'radarr_api_key', 'profileId', ${alias}.provider_specifics->>'radarr_profile_id', 'rootFolderPath', ${alias}.provider_specifics->>'radarr_root_folder_path', 'syncCollectionIds', ${alias}.provider_specifics->'radarr_sync_collection_ids') || (CASE WHEN jsonb_typeof(${alias}.provider_specifics->'radarr_tag_ids') = 'array' THEN jsonb_build_object('tagIds', ${alias}.provider_specifics->'radarr_tag_ids') ELSE '{}'::jsonb END)
	WHEN 'sonarr' THEN jsonb_build_object('kind', 'sonarr', 'baseUrl', ${alias}.provider_specifics->>'sonarr_base_url', 'apiKey', ${alias}.provider_specifics->>'sonarr_api_key', 'profileId', ${alias}.provider_specifics->>'sonarr_profile_id', 'rootFolderPath', ${alias}.provider_specifics->>'sonarr_root_folder_path', 'syncCollectionIds', ${alias}.provider_specifics->'sonarr_sync_collection_ids') || (CASE WHEN jsonb_typeof(${alias}.provider_specifics->'sonarr_tag_ids') = 'number' THEN jsonb_build_object('tagIds', jsonb_build_array(${alias}.provider_specifics->'sonarr_tag_ids')) ELSE '{}'::jsonb END)
	WHEN 'jellyfin_push' THEN jsonb_build_object('kind', 'jellyfin_push', 'baseUrl', ${alias}.provider_specifics->>'jellyfin_push_base_url', 'username', ${alias}.provider_specifics->>'jellyfin_push_username') || (CASE WHEN ${alias}.provider_specifics->>'jellyfin_push_password' IS NOT NULL THEN jsonb_build_object('password', ${alias}.provider_specifics->>'jellyfin_push_password') ELSE '{}'::jsonb END)
END`;

/** The V2 provider of a V1 integration. V1's YouTube Music provider only read music. */
const providerSlugSql = (alias: string) =>
	`CASE ${alias}.provider WHEN 'youtube_music' THEN 'youtube' ELSE ${alias}.provider END`;

/** V1 providers with no V2 equivalent. Their integrations are reported to their owners as omitted. */
const removedProvidersSql = ["generic_json", "ryot_browser_extension"]
	.map(quoteSqlString)
	.join(", ");

const LegacyIntegrationSettings = Schema.Struct({
	id: Schema.String,
	lot: Schema.String,
	userId: Schema.String,
	provider: Schema.String,
	settings: Schema.Record(Schema.String, Schema.Unknown),
});

export const readLegacyIntegrationSettings = Effect.fn("readLegacyIntegrationSettings")(function* (
	connection: SqlConnection.Connection,
) {
	const rows: ReadonlyArray<unknown> = yield* connection.execute(
		`SELECT oi.id, oi.lot, oi.user_id AS "userId", ${providerSlugSql("oi")} AS provider, ${legacyProviderSpecificsSql("oi")} AS settings FROM "old_integration" oi WHERE oi.provider NOT IN (${removedProvidersSql}) ORDER BY oi.id`,
		[],
		undefined,
	);
	return yield* Effect.orDie(
		Schema.decodeUnknownEffect(Schema.Array(LegacyIntegrationSettings))(rows),
	);
});

export const migrateLegacyIntegrations = Effect.fn("migrateLegacyIntegrations")(function* (
	connection: SqlConnection.Connection,
	input: {
		invalidUrls: ReadonlySet<string>;
		providerSlugs: ReadonlyArray<string>;
		installations: ReadonlyArray<{ userId: string; installationId: string }>;
	},
) {
	const installationValuesSql =
		input.installations
			.map((row) => `(${quoteSqlString(row.userId)}, ${quoteSqlString(row.installationId)})`)
			.join(", ") || "(NULL::text, NULL::text)";
	yield* connection.executeRaw(
		`CREATE TEMP TABLE _invalid_integration_urls AS SELECT unnest($1::text[]) AS id`,
		[[...input.invalidUrls]],
	);
	yield* connection
		.executeRaw(
			`
DO $$
DECLARE
	anomaly_count int;
	anomaly_seq int;
	removed_rows int;
	rows_inserted int;
	started_at timestamptz := clock_timestamp();
	unknown_providers text;
	conflicting_integration_ids text;
	invalid_required_field_ids text;
	unresolved_installation_ids text;
BEGIN
	${buildRequireLegacyTableSql("old_integration -> integration", "old_integration")}

	SELECT string_agg(DISTINCT oi.provider, ', ' ORDER BY oi.provider)
	INTO unknown_providers
	FROM "old_integration" oi
	WHERE ${providerSlugSql("oi")} NOT IN (${removedProvidersSql}, ${input.providerSlugs.map(quoteSqlString).join(", ")});
	IF unknown_providers IS NOT NULL THEN
		RAISE EXCEPTION 'old_integration -> integration: these legacy integration providers do not exist in this build''s media plugin, so the integrations using them would silently stop working: %. Delete those integrations in the V1 database, or use a build whose media plugin provides them, then start the server again.', unknown_providers;
	END IF;

	SELECT string_agg(id, ', ' ORDER BY id)
	INTO invalid_required_field_ids
	FROM "old_integration"
	WHERE
		(provider = 'audiobookshelf' AND provider_specifics->>'audiobookshelf_token' IS NULL)
		OR (provider = 'komga' AND provider_specifics->>'komga_api_key' IS NULL)
		OR (provider = 'plex_yank' AND provider_specifics->>'plex_yank_token' IS NULL)
		OR (provider = 'youtube_music' AND (
			provider_specifics->>'youtube_music_timezone' IS NULL
			OR provider_specifics->>'youtube_music_auth_cookie' IS NULL))
		OR (provider = 'radarr' AND (
			provider_specifics->>'radarr_api_key' IS NULL
			OR provider_specifics->>'radarr_profile_id' IS NULL
			OR provider_specifics->>'radarr_root_folder_path' IS NULL
			OR provider_specifics->'radarr_sync_collection_ids' IS NULL))
		OR (provider = 'sonarr' AND (
			provider_specifics->>'sonarr_api_key' IS NULL
			OR provider_specifics->>'sonarr_profile_id' IS NULL
			OR provider_specifics->>'sonarr_root_folder_path' IS NULL
			OR provider_specifics->'sonarr_sync_collection_ids' IS NULL))
		OR (provider = 'jellyfin_push' AND provider_specifics->>'jellyfin_push_username' IS NULL);
	IF invalid_required_field_ids IS NOT NULL THEN
		RAISE EXCEPTION 'old_integration -> integration: these legacy integrations are missing settings that this build''s provider requires, so they cannot be migrated as working integrations: %. Fill in the missing settings in the V1 database, or delete those integrations, then start the server again.', invalid_required_field_ids;
	END IF;

	SELECT string_agg(oi.id, ', ' ORDER BY oi.id)
	INTO unresolved_installation_ids
	FROM "old_integration" oi
	WHERE oi.provider NOT IN (${removedProvidersSql})
		AND NOT EXISTS (
			SELECT 1
			FROM (VALUES ${installationValuesSql}) installations(user_id, installation_id)
			WHERE installations.user_id = oi.user_id
		);
	IF unresolved_installation_ids IS NOT NULL THEN
		RAISE EXCEPTION 'old_integration -> integration: these legacy integrations belong to a user with no ready media plugin installation, so there is nothing in V2 to attach them to: %. Installations are created earlier in this same run, so this is a defect in this migration rather than in the legacy data. Keep the dump and report it; retrying will not change the result.', unresolved_installation_ids;
	END IF;

	SELECT string_agg(oi.id, ', ' ORDER BY oi.id)
	INTO conflicting_integration_ids
	FROM "old_integration" oi
	INNER JOIN "integration" existing ON existing.id = oi.id
	INNER JOIN (VALUES ${installationValuesSql}) installations(user_id, installation_id)
		ON installations.user_id = oi.user_id
	WHERE oi.provider NOT IN (${removedProvidersSql})
		AND (
			existing.user_id IS DISTINCT FROM oi.user_id
			OR existing.lot IS DISTINCT FROM oi.lot
			OR existing.provider IS DISTINCT FROM ${providerSlugSql("oi")}
			OR existing.plugin_installation_id IS DISTINCT FROM installations.installation_id
		);
	IF conflicting_integration_ids IS NOT NULL THEN
		RAISE EXCEPTION 'old_integration -> integration: existing V2 rows reuse these legacy integration IDs with different user, provider, lot, or installation identity: %. This database was partly migrated by a different build; restore the V1 dump and start again.', conflicting_integration_ids;
	END IF;

	INSERT INTO "integration" (
		"id",
		"user_id",
		"lot",
		"provider",
		"webhook_token",
		"plugin_installation_id",
		"name",
		"is_disabled",
		"minimum_progress",
		"maximum_progress",
		"extra_settings",
		"provider_specifics",
		"client_provider_specifics",
		"created_at",
		"last_finished_at",
		"updated_at"
	)
	SELECT
		oi.id,
		oi.user_id,
		oi.lot,
		${providerSlugSql("oi")},
		CASE WHEN oi.lot = 'sink' THEN oi.id ELSE NULL END,
		installations.installation_id,
		COALESCE(
			NULLIF(${trimSql("oi.extra_settings->>'consumed_on'")}, ''),
			NULLIF(${trimSql("oi.name")}, '')
		),
		COALESCE(oi.is_disabled, false),
		COALESCE(oi.minimum_progress, 2),
		COALESCE(oi.maximum_progress, 95),
		jsonb_build_object(
			'disableOnContinuousErrors',
			COALESCE((oi.extra_settings->>'disable_on_continuous_errors')::boolean, false)
		),
		${legacyProviderSpecificsSql("oi")},
		'{}'::jsonb,
		oi.created_on,
		oi.last_finished_at,
		oi.created_on
	FROM "old_integration" oi
	INNER JOIN (VALUES ${installationValuesSql}) installations(user_id, installation_id)
		ON installations.user_id = oi.user_id
	WHERE oi.provider NOT IN (${removedProvidersSql})
	AND oi.id NOT IN (SELECT id FROM _invalid_integration_urls)
	ON CONFLICT ("id") DO NOTHING;

	GET DIAGNOSTICS rows_inserted = ROW_COUNT;
	SELECT count(*)
	INTO removed_rows
	FROM "old_integration"
	WHERE provider IN (${removedProvidersSql});
	INSERT INTO "upgrade_outcome" (user_id, source_kind, source_id, category, name, status, reason, entity_id)
	SELECT oi.user_id, 'integration', oi.id, 'integration', coalesce(oi.name, initcap(replace(oi.provider::text, '_', ' '))),
		CASE WHEN dest.id IS NULL THEN 'omitted' ELSE 'transferred' END,
		CASE WHEN dest.id IS NOT NULL THEN NULL WHEN oi.provider IN (${removedProvidersSql}) THEN 'unsupported' ELSE 'invalid-url' END, NULL
	FROM "old_integration" oi
	LEFT JOIN "integration" dest ON dest.id = oi.id AND dest.user_id = oi.user_id
	ON CONFLICT DO NOTHING;

	${buildReportSql("old_integration -> integration", [{ count: "rows_inserted", message: "row(s) migrated" }])}
	${buildReportSql("old_integration -> integration", [{ count: "removed_rows", message: "integration row(s) skipped because their provider was removed in V2" }])}
${buildAnomalyReportSql({
	seqVariable: "anomaly_seq",
	countVariable: "anomaly_count",
	code: "integration-invalid-url",
	source: "_invalid_integration_urls",
	phase: "old_integration -> integration",
	message: "Integrations with invalid URLs were skipped. Set them up again with valid URLs.",
	detail: buildReportDetailSql({
		key: "id",
		label: "'Integration ' || id",
		provenance: [["Integration ID", "id"]],
		sentence: "'The integration URL was invalid.'",
	}),
})}
END $$;
`,
			[],
		)
		.pipe(
			Effect.ensuring(
				connection.executeRaw("DROP TABLE _invalid_integration_urls", []).pipe(Effect.orDie),
			),
		);
});
