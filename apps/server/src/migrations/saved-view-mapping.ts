import { buildReportSql, quoteSqlString } from "./shared";

const featurePreference = (path: string) =>
	`COALESCE((legacy_user."preferences" #>> '{features_enabled,${path}}')::boolean, true)`;

const mediaSpecificPreference = (mediaLot: string) =>
	`COALESCE((legacy_user."preferences" #> '{features_enabled,media,specific}') ? ${quoteSqlString(mediaLot)}, true)`;

const mediaEnabled = featurePreference("media,enabled");

const mediaViewHiddenExpression = (mediaLot: string) =>
	`NOT (${mediaEnabled} AND ${mediaSpecificPreference(mediaLot)})`;

const mediaViewMappings = [
	{ mediaLot: "book", savedViewSlug: "all-books" },
	{ mediaLot: "show", savedViewSlug: "all-shows" },
	{ mediaLot: "movie", savedViewSlug: "all-movies" },
	{ mediaLot: "anime", savedViewSlug: "all-anime" },
	{ mediaLot: "manga", savedViewSlug: "all-manga" },
	{ mediaLot: "music", savedViewSlug: "all-music" },
	{ mediaLot: "podcast", savedViewSlug: "all-podcasts" },
	{ mediaLot: "audio_book", savedViewSlug: "all-audiobooks" },
	{ mediaLot: "video_game", savedViewSlug: "all-video-games" },
	{ mediaLot: "comic_book", savedViewSlug: "all-comic-books" },
	{ mediaLot: "visual_novel", savedViewSlug: "all-visual-novels" },
] as const;

const mediaGroupSavedViewSlugs = [
	"all-book-series",
	"all-movie-series",
	"all-music-albums",
	"all-audiobook-series",
	"all-comic-book-series",
	"all-video-game-franchises",
] as const;

export const legacySavedViewTargets = {
	kernel: ["collections", "calendar", "analytics"],
	fitness: ["all-exercises", "all-workouts", "all-workout-templates", "all-measurements"],
	media: [
		"all-people",
		"all-companies",
		...mediaViewMappings.map(({ savedViewSlug }) => savedViewSlug),
		...mediaGroupSavedViewSlugs,
	],
} as const;

const hiddenExpressionBySlug = new Map<string, string>([
	["calendar", `NOT ${featurePreference("others,calendar")}`],
	["analytics", `NOT ${featurePreference("analytics,enabled")}`],
	["collections", `NOT ${featurePreference("others,collections")}`],
	["all-people", `NOT (${mediaEnabled} AND ${featurePreference("media,people")})`],
	["all-companies", `NOT (${mediaEnabled} AND ${featurePreference("media,people")})`],
	...mediaGroupSavedViewSlugs.map(
		(slug) => [slug, `NOT (${mediaEnabled} AND ${featurePreference("media,groups")})`] as const,
	),
	...mediaViewMappings.map(
		({ mediaLot, savedViewSlug }) => [savedViewSlug, mediaViewHiddenExpression(mediaLot)] as const,
	),
	["all-exercises", `NOT ${featurePreference("fitness,enabled")}`],
	[
		"all-workouts",
		`NOT (${featurePreference("fitness,enabled")} AND ${featurePreference("fitness,workouts")})`,
	],
	[
		"all-measurements",
		`NOT (${featurePreference("fitness,enabled")} AND ${featurePreference("fitness,measurements")})`,
	],
	[
		"all-workout-templates",
		`NOT (${featurePreference("fitness,enabled")} AND ${featurePreference("fitness,templates")})`,
	],
]);

export const buildLegacySavedViewStateMigrationSql = (
	installations: ReadonlyArray<{
		userId: string;
		mediaInstallationId: string;
		fitnessInstallationId: string;
	}>,
	plugins: { mediaPluginId: string; fitnessPluginId: string },
) => {
	const slugPluginPairs = [
		...legacySavedViewTargets.kernel.map((slug) => `(${quoteSqlString(slug)}, NULL::text)`),
		...legacySavedViewTargets.media.map(
			(slug) => `(${quoteSqlString(slug)}, ${quoteSqlString(plugins.mediaPluginId)}::text)`,
		),
		...legacySavedViewTargets.fitness.map(
			(slug) => `(${quoteSqlString(slug)}, ${quoteSqlString(plugins.fitnessPluginId)}::text)`,
		),
	].join(", ");
	const hiddenCases = [...hiddenExpressionBySlug.entries()]
		.map(([slug, expression]) => `\t\t\tWHEN ${quoteSqlString(slug)} THEN ${expression}`)
		.join("\n");
	const installationsValues = installations
		.map(
			(row) =>
				`(${quoteSqlString(row.userId)}, ${quoteSqlString(row.mediaInstallationId)}, ${quoteSqlString(row.fitnessInstallationId)})`,
		)
		.join(", ");
	const desiredCtes = `installations (user_id, media_installation_id, fitness_installation_id) AS (
		VALUES ${installationsValues}
	),
	desired_slug (slug, plugin_id) AS (
		VALUES ${slugPluginPairs}
	),
	desired AS (
		SELECT legacy_user.id AS user_id, desired_slug.slug, desired_slug.plugin_id,
			CASE desired_slug.slug
${hiddenCases}
				ELSE false
			END AS is_hidden
		FROM "old_user" legacy_user
		INNER JOIN installations ON installations.user_id = legacy_user.id
		CROSS JOIN desired_slug
	),
	effective AS (
		SELECT definition."slug", active_plugin."id" AS plugin_id, definition."sort_order"
		FROM "definition_saved_view" definition
		LEFT JOIN "plugin" active_plugin ON active_plugin."active_revision_id" = definition."plugin_revision_id"
		WHERE definition."plugin_revision_id" IS NULL OR active_plugin."id" IS NOT NULL
	)`;
	return `
DO $$
DECLARE
	rows_inserted int;
	missing_count int;
	missing_sample text;
	started_at timestamptz := clock_timestamp();
BEGIN
	WITH ${desiredCtes},
	created AS (
		INSERT INTO application (id, user_id, revision, is_default)
		SELECT source.id, source.id, 1, true
		FROM old_user source JOIN installations ON installations.user_id = source.id
		WHERE jsonb_typeof(source.preferences -> 'features_enabled') = 'object'
		ON CONFLICT DO NOTHING
		RETURNING id, user_id
	)
	INSERT INTO application_revision (application_id, revision, author, change, home, selection)
	SELECT created.id, 1, 'owner', '{"kind":"created"}'::jsonb, '[]'::jsonb, COALESCE(jsonb_agg(
		CASE WHEN desired.plugin_id IS NULL THEN 'k:' || desired.slug
			WHEN desired.plugin_id = ${quoteSqlString(plugins.mediaPluginId)}
			THEN 'v:' || installations.media_installation_id || ':' || desired.slug
			ELSE 'v:' || installations.fitness_installation_id || ':' || desired.slug
		END ORDER BY desired.plugin_id IS NOT NULL, desired.plugin_id = ${quoteSqlString(plugins.fitnessPluginId)}, effective.sort_order, desired.slug
	) FILTER (WHERE NOT desired.is_hidden), '[]'::jsonb)
	FROM created JOIN installations USING (user_id) JOIN desired USING (user_id)
	JOIN effective ON effective.slug = desired.slug AND effective.plugin_id IS NOT DISTINCT FROM desired.plugin_id
	GROUP BY created.id;
	GET DIAGNOSTICS rows_inserted = ROW_COUNT;

	WITH ${desiredCtes}
	SELECT count(*) INTO missing_count
	FROM desired
	LEFT JOIN effective
		ON effective."slug" = desired.slug
		AND effective."plugin_id" IS NOT DISTINCT FROM desired.plugin_id
	WHERE effective."slug" IS NULL;
	IF missing_count > 0 THEN
		WITH ${desiredCtes}
		SELECT string_agg(sample.label, '; ' ORDER BY sample.label)
		INTO missing_sample
		FROM (
			SELECT (desired.user_id || '/' || desired.slug) AS label
			FROM desired
			LEFT JOIN effective
				ON effective."slug" = desired.slug
				AND effective."plugin_id" IS NOT DISTINCT FROM desired.plugin_id
			WHERE effective."slug" IS NULL
			ORDER BY desired.user_id, desired.slug LIMIT 20
		) sample;
		RAISE EXCEPTION 'legacy saved-view state: % expected built-in saved view(s) have no effective definition, so their hidden state cannot be migrated (sample: %). Use a build whose saved-view set covers these slugs, then start the server again.', missing_count, missing_sample;
	END IF;

	INSERT INTO "upgrade_outcome" (user_id, source_kind, source_id, category, name, status, reason, entity_id)
	WITH ${desiredCtes}
	SELECT DISTINCT user_id, 'preferences', user_id, 'preferences', '', 'transferred', NULL, NULL
	FROM desired
	JOIN "old_user" source ON source.id = desired.user_id
	WHERE jsonb_typeof(source.preferences -> 'features_enabled') = 'object'
	ON CONFLICT DO NOTHING;

	${buildReportSql("legacy saved-view state", [{ count: "rows_inserted", message: "application selection(s) migrated" }])}
END $$;
`;
};
