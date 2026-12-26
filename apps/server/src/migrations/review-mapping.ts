import {
	buildEpisodeAbsentDetailSql,
	buildEpisodeAmbiguousDetailSql,
	buildEpisodeResolutionFallbackSql,
	handedOffConsequence,
} from "./episode-resolution-sql";
import {
	buildHistoryHandoffStagingSql,
	episodeLocatorSql,
	historyOutcomeSql,
	isoUtcSql,
} from "./history-handoff-sql";
// V1 review.entity_id (generated COALESCE of the entity FK columns) equals the V2 entity.id since
// legacy ids are preserved; reviews whose entity was not migrated are skipped via INNER JOIN.
// V1's Trakt import stored some ratings on a larger scale; _legacy_review_rating_scale brings those
// users' ratings above 100 back down. Manga chapter is a rust_decimal JSON string, extracted with
// ->> before ::float8. Exercise reviews keep only rating and text because their event schema rejects
// unknown keys. Dropped: visibility, comments (no V2 equivalent).
import {
	buildAnomalyReportSql,
	buildReportDetailSql,
	buildReportSql,
	buildRequireLegacyTableSql,
	quoteSqlString,
} from "./shared";

const reviewReportPhase = "review -> event";

const reviewAmbiguousDetailSql = buildEpisodeAmbiguousDetailSql("u");

const seasonIdentity = {
	key: "u.legacy_record_id",
	label: "u.parent_name || ' — season ' || u.requested_season",
	provenance: [
		["Title", "u.parent_name"],
		["Entity", "u.parent_entity_id"],
		["Legacy row", "u.legacy_record_id"],
		["User", "u.user_id"],
	] as const,
};

const reviewSeasonAbsentDetailSql = (consequence: string) =>
	buildReportDetailSql({
		...seasonIdentity,
		sentence: `format(
			'The show''s stored season list has no season %s — it has %s — so ${consequence}.',
			u.requested_season, u.available_summary)`,
	});

const reviewSeasonAmbiguousDetailSql = buildReportDetailSql({
	...seasonIdentity,
	sentence: `format(
		'%s stored seasons claim that number, so there was no way to tell which one was meant.',
		u.candidate_count)`,
});

const seasonOnlyLocatorSql = (review: string) => `COALESCE(
		(${review}.show_extra_information ->> 'season') ~ '^[0-9]+$'
		AND NOT COALESCE((${review}.show_extra_information ->> 'episode') ~ '^[0-9]+$', false),
		false
	)`;

const buildReviewSeasonsSql = (mediaPluginId: string) => `
	CREATE TEMP TABLE _legacy_review_seasons ON COMMIT DROP AS
	SELECT
		show.id AS parent_entity_id,
		season.properties ->> 'seasonNumber' AS season_number,
		CASE WHEN COUNT(*) = 1 THEN MIN(season.id) END AS entity_id,
		COUNT(*) AS candidate_count
	FROM (SELECT DISTINCT entity_id FROM "review") reviewed
	INNER JOIN "entity" show ON show.id = reviewed.entity_id AND show.entity_schema_slug = 'show'
	INNER JOIN "relationship" season_rel
		ON  season_rel.source_entity_id = show.id
		AND season_rel.relationship_schema_slug = 'show-to-show-season'
		AND season_rel.relationship_schema_plugin_id = ${quoteSqlString(mediaPluginId)}
		AND (season_rel.user_id = show.user_id OR season_rel.user_id IS NULL)
	INNER JOIN "entity" season
		ON  season.id = season_rel.target_entity_id
		AND season.entity_schema_slug = 'show-season'
		AND season.entity_schema_plugin_id = ${quoteSqlString(mediaPluginId)}
		AND (season.user_id = show.user_id OR season.user_id IS NULL)
	WHERE season.properties ->> 'seasonNumber' IS NOT NULL
	GROUP BY show.id, season.properties ->> 'seasonNumber';

	CREATE UNIQUE INDEX ON _legacy_review_seasons (parent_entity_id, season_number);
	ANALYZE _legacy_review_seasons;
`;

/** Oversized ratings run to 1000 in steps of 100 for some users and to 2000 in steps of 200 for others. */
const reviewRatingScaleSql = `
	CREATE TEMP TABLE _legacy_review_rating_scale ON COMMIT DROP AS
	SELECT user_id, CASE WHEN MAX(rating) > 1000 THEN 20 ELSE 10 END AS divisor
	FROM "review"
	WHERE rating > 100
	GROUP BY user_id;

	CREATE UNIQUE INDEX ON _legacy_review_rating_scale (user_id);
	ANALYZE _legacy_review_rating_scale;
`;

const showSeasonResolutionSql = (review: string, entity: string) => `
	LEFT JOIN _legacy_review_seasons show_season
		ON ${entity}.entity_schema_slug = 'show' AND ${seasonOnlyLocatorSql(review)}
		AND show_season.parent_entity_id = ${review}.entity_id
		AND show_season.season_number = ${review}.show_extra_information ->> 'season'`;

const reviewPropertiesSql = (r: string) => `jsonb_strip_nulls(
	jsonb_build_object(
		'rating', CASE
			WHEN ${r}.rating > 100 THEN LEAST(${r}.rating / (
				SELECT scale.divisor FROM _legacy_review_rating_scale scale
				WHERE scale.user_id = ${r}.user_id
			), 100)
			ELSE ${r}.rating
		END,
		'text',   NULLIF(${r}.text, '')
	) || CASE WHEN ${r}.entity_schema_slug = 'exercise' THEN '{}'::jsonb ELSE jsonb_build_object(
		'isSpoiler', ${r}.is_spoiler,
		'position',  CASE
			WHEN ${r}.entity_schema_slug = 'anime' AND ${r}.anime_extra_information ->> 'episode' IS NOT NULL THEN jsonb_build_object(
				'unit', 'episodes',
				'position', (${r}.anime_extra_information ->> 'episode')::int
			)
			WHEN ${r}.entity_schema_slug = 'manga' AND NULLIF(${r}.manga_extra_information ->> 'chapter', '') IS NOT NULL THEN jsonb_build_object(
				'unit', 'chapters',
				'position', (${r}.manga_extra_information ->> 'chapter')::float8,
				'volume', (${r}.manga_extra_information ->> 'volume')::int
			)
			WHEN ${r}.entity_schema_slug = 'manga' AND ${r}.manga_extra_information ->> 'volume' IS NOT NULL THEN jsonb_build_object(
				'unit', 'volumes',
				'position', (${r}.manga_extra_information ->> 'volume')::int
			)
		END
	) END
)`;

export const buildReviewMigrationSql = (mediaPluginId: string) => `
DO $$
DECLARE
	batch_size constant int := 10000;
	batch_rows_inserted int;
	cursor_id text := '';
	next_cursor_id text;
	rows_inserted int := 0;
	unresolved_absent_rows int := 0;
	unresolved_ambiguous_rows int := 0;
	unresolved_season_absent_rows int := 0;
	unresolved_season_ambiguous_rows int := 0;
	handed_off_episode_rows int := 0;
	handed_off_season_rows int := 0;
	report_seq int;
	started_at timestamptz := clock_timestamp();
BEGIN
	${buildRequireLegacyTableSql("review -> event", "review")}

	${buildEpisodeResolutionFallbackSql(mediaPluginId)}
	${buildReviewSeasonsSql(mediaPluginId)}
	${reviewRatingScaleSql}

	LOOP
		WITH batch AS (
			SELECT r.id AS id
			FROM "review" r
			WHERE r.id > cursor_id
			ORDER BY r.id
			LIMIT batch_size
		)
		SELECT MAX(batch.id) INTO next_cursor_id FROM batch;

		EXIT WHEN next_cursor_id IS NULL;

		INSERT INTO "event" (
			"id",
			"user_id",
			"entity_id",
			"event_schema_slug",
			"event_schema_plugin_id",
			"properties",
			"created_at",
			"occurred_at"
		)
		WITH rows AS (
			SELECT
				r.id,
				r.user_id,
				r.entity_id,
				r.rating,
				r.text,
				r.is_spoiler,
				r.anime_extra_information,
				r.manga_extra_information,
				r.show_extra_information,
				r.podcast_extra_information,
				r.posted_on,
				e.entity_schema_slug,
				e.entity_schema_plugin_id,
				show_episode.entity_id AS show_episode_entity_id,
				show_season.entity_id AS show_season_entity_id,
				${seasonOnlyLocatorSql("r")} AS has_show_season_locator,
				podcast_episode.entity_id AS podcast_episode_entity_id,
				-- A missing locator regex-matches to NULL, which would make the
				-- WHERE NOT below evaluate to NULL and silently drop the review.
				COALESCE(
					(r.show_extra_information ->> 'season') ~ '^[0-9]+$'
					AND (r.show_extra_information ->> 'episode') ~ '^[0-9]+$',
					false
				) AS has_show_episode_locator,
				COALESCE(
					(r.podcast_extra_information ->> 'episode') ~ '^[0-9]+$',
					false
				) AS has_podcast_episode_locator
			FROM "review" r
			INNER JOIN "entity" e ON e.id = r.entity_id
			LEFT JOIN _legacy_show_episode_resolution show_episode
				ON e.entity_schema_slug = 'show'
				AND show_episode.parent_entity_id = r.entity_id
				AND show_episode.season_number = r.show_extra_information ->> 'season'
				AND show_episode.episode_number = r.show_extra_information ->> 'episode'
				AND (r.show_extra_information ->> 'season') ~ '^[0-9]+$'
				AND (r.show_extra_information ->> 'episode') ~ '^[0-9]+$'
			LEFT JOIN _legacy_podcast_episode_resolution podcast_episode
				ON e.entity_schema_slug = 'podcast'
				AND podcast_episode.parent_entity_id = r.entity_id
				AND podcast_episode.episode_number = r.podcast_extra_information ->> 'episode'
				AND (r.podcast_extra_information ->> 'episode') ~ '^[0-9]+$'
			${showSeasonResolutionSql("r", "e")}
			WHERE r.id > cursor_id
			  AND r.id <= next_cursor_id
		)
		SELECT
			r.id,
			r.user_id,
			COALESCE(r.show_episode_entity_id, r.podcast_episode_entity_id, r.show_season_entity_id, r.entity_id),
			'review',
			r.entity_schema_plugin_id,
			${reviewPropertiesSql("r")},
			r.posted_on,
			r.posted_on
		FROM rows r
		WHERE NOT (
			r.entity_schema_slug = 'show'
			AND r.has_show_episode_locator
			AND r.show_episode_entity_id IS NULL
		)
		  AND NOT (
			r.entity_schema_slug = 'show'
			AND r.has_show_season_locator
			AND r.show_season_entity_id IS NULL
		)
		  AND NOT (
			r.entity_schema_slug = 'podcast'
			AND r.has_podcast_episode_locator
			AND r.podcast_episode_entity_id IS NULL
		)
		ON CONFLICT DO NOTHING;
		GET DIAGNOSTICS batch_rows_inserted = ROW_COUNT;

		rows_inserted := rows_inserted + batch_rows_inserted;
		cursor_id := next_cursor_id;
	END LOOP;

	-- Reviews keep the numeric guards below, so an unresolved review is either absent from the stored
	-- episode list or claimed by several episodes, never malformed as a seen row can be.
	CREATE TEMP TABLE _review_unresolved_positions ON COMMIT DROP AS
	SELECT
		rv.id                AS legacy_record_id,
		rv.user_id           AS user_id,
		e.id                 AS parent_entity_id,
		e.name               AS parent_name,
		e.entity_schema_slug AS kind,
		CASE WHEN e.entity_schema_slug = 'show'
			THEN rv.show_extra_information ->> 'season' END AS requested_season,
		CASE
			WHEN e.entity_schema_slug = 'show'    THEN rv.show_extra_information    ->> 'episode'
			WHEN e.entity_schema_slug = 'podcast' THEN rv.podcast_extra_information ->> 'episode'
		END AS requested_episode,
		COALESCE(show_coordinate.candidate_count, podcast_coordinate.candidate_count) AS candidate_count,
		COALESCE(inventory.available_summary, 'none') AS available_summary,
		EXISTS (
			SELECT 1 FROM _legacy_show_episode_coordinates season_probe
			WHERE season_probe.parent_entity_id = e.id
			  AND season_probe.season_number = rv.show_extra_information ->> 'season'
		) AS season_exists,
		CASE
			WHEN COALESCE(show_coordinate.candidate_count, podcast_coordinate.candidate_count) > 1
				THEN 'ambiguous'
			ELSE 'absent'
		END AS cause
	FROM "review" rv
	INNER JOIN "entity" e ON e.id = rv.entity_id
	LEFT JOIN _legacy_show_episode_resolution show_episode
		ON e.entity_schema_slug = 'show'
		AND show_episode.parent_entity_id = rv.entity_id
		AND show_episode.season_number = rv.show_extra_information ->> 'season'
		AND show_episode.episode_number = rv.show_extra_information ->> 'episode'
	LEFT JOIN _legacy_podcast_episode_resolution podcast_episode
		ON e.entity_schema_slug = 'podcast'
		AND podcast_episode.parent_entity_id = rv.entity_id
		AND podcast_episode.episode_number = rv.podcast_extra_information ->> 'episode'
	LEFT JOIN _legacy_show_episode_coordinates show_coordinate
		ON e.entity_schema_slug = 'show'
		AND show_coordinate.parent_entity_id = rv.entity_id
		AND show_coordinate.season_number = rv.show_extra_information ->> 'season'
		AND show_coordinate.episode_number = rv.show_extra_information ->> 'episode'
	LEFT JOIN _legacy_podcast_episode_coordinates podcast_coordinate
		ON e.entity_schema_slug = 'podcast'
		AND podcast_coordinate.parent_entity_id = rv.entity_id
		AND podcast_coordinate.episode_number = rv.podcast_extra_information ->> 'episode'
	LEFT JOIN _legacy_episodic_inventory inventory ON inventory.parent_entity_id = e.id
	WHERE (
			e.entity_schema_slug = 'show'
			AND (rv.show_extra_information ->> 'season') ~ '^[0-9]+$'
			AND (rv.show_extra_information ->> 'episode') ~ '^[0-9]+$'
			AND show_episode.entity_id IS NULL
		)
		OR (
			e.entity_schema_slug = 'podcast'
			AND (rv.podcast_extra_information ->> 'episode') ~ '^[0-9]+$'
			AND podcast_episode.entity_id IS NULL
		);

	CREATE TEMP TABLE _review_unresolved_seasons ON COMMIT DROP AS
	SELECT
		rv.id                AS legacy_record_id,
		rv.user_id           AS user_id,
		e.id                 AS parent_entity_id,
		e.name               AS parent_name,
		rv.show_extra_information ->> 'season' AS requested_season,
		COALESCE(show_season.candidate_count, 0) AS candidate_count,
		COALESCE(inventory.available_summary, 'none') AS available_summary
	FROM "review" rv
	INNER JOIN "entity" e ON e.id = rv.entity_id
	${showSeasonResolutionSql("rv", "e")}
	LEFT JOIN _legacy_episodic_inventory inventory ON inventory.parent_entity_id = e.id
	WHERE show_season.entity_id IS NULL
	  AND e.entity_schema_slug = 'show'
	  AND ${seasonOnlyLocatorSql("rv")};

	${buildHistoryHandoffStagingSql({
		kind: "review",
		stagedTable: "_review_handoff",
		candidates: `
			SELECT u.legacy_record_id, u.user_id, u.parent_entity_id, jsonb_build_object(
				'eventSchemaSlug', 'review',
				'occurredAt', ${isoUtcSql("r.posted_on")},
				'episode', u.episode,
				'properties', ${reviewPropertiesSql("r")}
			) AS event
			FROM (
				SELECT legacy_record_id, user_id, parent_entity_id, ${episodeLocatorSql("p")} AS episode
				FROM _review_unresolved_positions p WHERE cause = 'absent'
				UNION ALL
				SELECT legacy_record_id, user_id, parent_entity_id,
					jsonb_build_object('type', 'show-season', 'seasonNumber', requested_season::numeric)
				FROM _review_unresolved_seasons WHERE candidate_count = 0
			) u
			INNER JOIN (
				SELECT review.*, entity.entity_schema_slug FROM "review" review
				INNER JOIN "entity" entity ON entity.id = review.entity_id
			) r ON r.id = u.legacy_record_id`,
	})}

	${buildAnomalyReportSql({
		phase: reviewReportPhase,
		seqVariable: "report_seq",
		code: "review-season-absent",
		countVariable: "unresolved_season_absent_rows",
		detail: reviewSeasonAbsentDetailSql("there was no season to attach this review to"),
		source: `_review_unresolved_seasons u WHERE u.candidate_count = 0
			AND NOT EXISTS (SELECT 1 FROM _review_handoff h WHERE h.legacy_record_id = u.legacy_record_id)`,
		message:
			"Some reviews were not carried over because the season they were written about does not exist in the show's stored season list. Each skipped review is listed below with what the stored list actually contains.",
	})}

	${buildAnomalyReportSql({
		phase: reviewReportPhase,
		seqVariable: "report_seq",
		code: "review-season-handed-off",
		countVariable: "handed_off_season_rows",
		detail: reviewSeasonAbsentDetailSql(handedOffConsequence("this review")),
		source: `_review_unresolved_seasons u
			WHERE EXISTS (SELECT 1 FROM _review_handoff h WHERE h.legacy_record_id = u.legacy_record_id)`,
		message:
			"Some reviews were written about a season that is not in the show's stored season list. Each of these reviews was handed to a Media history import run in its user's imports, which fetches the show from its provider and records the review if the provider lists that season; that run's report lists any it still cannot place.",
	})}

	${buildAnomalyReportSql({
		phase: reviewReportPhase,
		seqVariable: "report_seq",
		code: "review-season-ambiguous",
		detail: reviewSeasonAmbiguousDetailSql,
		countVariable: "unresolved_season_ambiguous_rows",
		source: "_review_unresolved_seasons u WHERE u.candidate_count > 1",
		message:
			"Some reviews were not carried over because more than one stored season claims the number they were written about, so there was no way to tell which season was reviewed.",
	})}

	${buildAnomalyReportSql({
		phase: reviewReportPhase,
		seqVariable: "report_seq",
		code: "review-episode-absent",
		countVariable: "unresolved_absent_rows",
		detail: buildEpisodeAbsentDetailSql("there was no episode to attach this review to", "u"),
		source: `_review_unresolved_positions u WHERE u.cause = 'absent'
			AND NOT EXISTS (SELECT 1 FROM _review_handoff h WHERE h.legacy_record_id = u.legacy_record_id)`,
		message:
			"Some reviews were not carried over because the episode they were written about does not exist in the show or podcast's stored episode list. Each skipped review is listed below with what the stored list actually contains.",
	})}

	${buildAnomalyReportSql({
		phase: reviewReportPhase,
		seqVariable: "report_seq",
		code: "review-episode-handed-off",
		countVariable: "handed_off_episode_rows",
		detail: buildEpisodeAbsentDetailSql(handedOffConsequence("this review"), "u"),
		source: `_review_unresolved_positions u
			WHERE EXISTS (SELECT 1 FROM _review_handoff h WHERE h.legacy_record_id = u.legacy_record_id)`,
		message:
			"Some reviews were written about an episode that is not in the show or podcast's stored episode list. Each of these reviews was handed to a Media history import run in its user's imports, which fetches the title from its provider and records the review if the provider lists that episode; that run's report lists any it still cannot place.",
	})}

	${buildAnomalyReportSql({
		phase: reviewReportPhase,
		seqVariable: "report_seq",
		code: "review-episode-ambiguous",
		detail: reviewAmbiguousDetailSql,
		countVariable: "unresolved_ambiguous_rows",
		source: "_review_unresolved_positions u WHERE u.cause = 'ambiguous'",
		message:
			"Some reviews were not carried over because more than one stored episode claims the position they were written about, so there was no way to tell which episode was reviewed.",
	})}

	${buildReportSql("review -> event", [{ count: "rows_inserted", message: "row(s) migrated total" }])}
${historyOutcomeSql("review")}
END $$;
`;
