import {
	kernelNotificationType,
	type NotificationType,
} from "@ryot-io/contract/modules/notifications/types";
import { PluginId } from "@ryot-io/contract/schema/brands";

import { buildReportSql, buildRequireLegacyTableSql } from "./shared";

/** The types each V1 event became. A V1 channel sent only the events it listed. */
const legacyEventTypes = (input: {
	readonly mediaPluginId: string;
	readonly fitnessPluginId: string;
}): Readonly<Record<string, readonly NotificationType[]>> => {
	const media = (...slugs: readonly string[]) =>
		slugs.map((slug) => ({ slug, pluginId: PluginId.make(input.mediaPluginId) }));
	return {
		review_posted: media("review.created"),
		outdated_seen_entries: media("media.progress-stale"),
		metadata_status_changed: media("media.status.changed"),
		metadata_episode_released: media("media.episode.discovered"),
		metadata_release_date_changed: media("media.release-date.changed"),
		metadata_episode_name_changed: media("media.episode.name.changed"),
		metadata_published: media("media.released", "media.video-published"),
		metadata_episode_images_changed: media("media.episode.images.changed"),
		metadata_number_of_seasons_changed: media("media.season-count.changed"),
		metadata_chapters_or_episodes_changed: media("media.content-count.changed"),
		notification_from_reminder_collection: [kernelNotificationType("reminder.due")],
		metadata_moved_from_completed_to_watchlist_collection: media("media.episodes-available"),
		person_metadata_associated: media("person.media.associated", "company.media.associated"),
		integration_disabled_due_to_too_many_errors: [{ pluginId: null, slug: "integration.disabled" }],
		new_workout_created: [
			{ slug: "workout.created", pluginId: PluginId.make(input.fitnessPluginId) },
		],
		person_metadata_group_associated: media(
			"person.media-group.associated",
			"company.media-group.associated",
		),
	};
};

const legacyEventTypeRows = (input: Parameters<typeof legacyEventTypes>[0]) =>
	Object.entries(legacyEventTypes(input))
		.flatMap(([event, types]) =>
			types.map((type) => `('${event}', '${JSON.stringify(type)}'::jsonb)`),
		)
		.join(",\n\t\t\t\t");

export const buildNotificationPlatformMigrationSql = (
	input: Parameters<typeof legacyEventTypes>[0],
) => `
DO $$
DECLARE
	rows_inserted int;
	started_at timestamptz := clock_timestamp();
	unknown_platforms text;
	invalid_platform_ids text;
BEGIN
	${buildRequireLegacyTableSql("old_notification_platform -> notification_channel", "old_notification_platform")}

	SELECT string_agg(DISTINCT lot, ', ' ORDER BY lot)
	INTO unknown_platforms
	FROM "old_notification_platform"
	WHERE lot NOT IN (
		'apprise', 'discord', 'email', 'gotify', 'ntfy',
		'push_bullet', 'push_over', 'push_safer', 'telegram'
	);
	IF unknown_platforms IS NOT NULL THEN
		RAISE EXCEPTION 'old_notification_platform -> notification_channel: these legacy notification types are not supported by this build, so the platforms using them would silently stop delivering: %. Delete those platforms in the V1 database, or use a build that supports them, then start the server again.', unknown_platforms;
	END IF;

	SELECT string_agg(id, ', ' ORDER BY id)
	INTO invalid_platform_ids
	FROM "old_notification_platform"
	WHERE
		platform_specifics IS NULL
		OR jsonb_typeof(platform_specifics) <> 'object'
		OR jsonb_typeof(platform_specifics->'d') <> 'object'
		OR (lot = 'apprise' AND (platform_specifics->>'t' IS DISTINCT FROM 'Apprise'
			OR nullif(btrim(platform_specifics->'d'->>'url'), '') IS NULL
			OR nullif(btrim(platform_specifics->'d'->>'key'), '') IS NULL))
		OR (lot = 'discord' AND (platform_specifics->>'t' IS DISTINCT FROM 'Discord'
			OR nullif(btrim(platform_specifics->'d'->>'url'), '') IS NULL))
		OR (lot = 'email' AND (platform_specifics->>'t' IS DISTINCT FROM 'Email'
			OR nullif(btrim(platform_specifics->'d'->>'email'), '') IS NULL))
		OR (lot = 'gotify' AND (platform_specifics->>'t' IS DISTINCT FROM 'Gotify'
			OR nullif(btrim(platform_specifics->'d'->>'url'), '') IS NULL
			OR nullif(btrim(platform_specifics->'d'->>'token'), '') IS NULL))
		OR (lot = 'ntfy' AND (platform_specifics->>'t' IS DISTINCT FROM 'Ntfy'
			OR nullif(btrim(platform_specifics->'d'->>'topic'), '') IS NULL))
		OR (lot = 'push_bullet' AND (platform_specifics->>'t' IS DISTINCT FROM 'PushBullet'
			OR nullif(btrim(platform_specifics->'d'->>'api_token'), '') IS NULL))
		OR (lot = 'push_over' AND (platform_specifics->>'t' IS DISTINCT FROM 'PushOver'
			OR nullif(btrim(platform_specifics->'d'->>'key'), '') IS NULL))
		OR (lot = 'push_safer' AND (platform_specifics->>'t' IS DISTINCT FROM 'PushSafer'
			OR nullif(btrim(platform_specifics->'d'->>'key'), '') IS NULL))
		OR (lot = 'telegram' AND (platform_specifics->>'t' IS DISTINCT FROM 'Telegram'
			OR nullif(btrim(platform_specifics->'d'->>'bot_token'), '') IS NULL
			OR nullif(btrim(platform_specifics->'d'->>'chat_id'), '') IS NULL));
	IF invalid_platform_ids IS NOT NULL THEN
		RAISE EXCEPTION 'old_notification_platform -> notification_channel: these legacy notification platforms are missing a required field for their type, so they cannot be migrated as working channels: %. Fix or delete them in the V1 database, then start the server again.', invalid_platform_ids;
	END IF;

	INSERT INTO "notification_channel" (
		"id",
		"user_id",
		"description",
		"platform_specifics",
		"is_disabled",
		"disabled_types",
		"created_at",
		"updated_at"
	)
	SELECT
		op.id,
		op.user_id,
		CASE op.lot
			WHEN 'apprise' THEN 'Apprise configured'
			WHEN 'discord' THEN 'Discord configured'
			WHEN 'email' THEN 'Email configured'
			WHEN 'gotify' THEN 'Gotify configured'
			WHEN 'ntfy' THEN 'ntfy configured'
			WHEN 'push_bullet' THEN 'PushBullet configured'
			WHEN 'push_over' THEN 'PushOver configured'
			WHEN 'push_safer' THEN 'PushSafer configured'
			WHEN 'telegram' THEN 'Telegram configured'
		END,
		CASE op.lot
			WHEN 'apprise' THEN jsonb_build_object(
				'kind', 'apprise',
				'baseUrl', op.platform_specifics->'d'->>'url',
				'key', op.platform_specifics->'d'->>'key'
			)
			WHEN 'discord' THEN jsonb_build_object(
				'kind', 'discord',
				'webhookUrl', op.platform_specifics->'d'->>'url'
			)
			WHEN 'email' THEN jsonb_build_object(
				'kind', 'email',
				'recipient', op.platform_specifics->'d'->>'email'
			)
			WHEN 'gotify' THEN jsonb_build_object(
				'kind', 'gotify',
				'baseUrl', op.platform_specifics->'d'->>'url',
				'token', op.platform_specifics->'d'->>'token'
			)
				|| CASE WHEN nullif(btrim(op.platform_specifics->'d'->>'priority'), '') IS NOT NULL
					THEN jsonb_build_object('priority', (op.platform_specifics->'d'->>'priority')::int)
					ELSE '{}'::jsonb END
			WHEN 'ntfy' THEN jsonb_build_object(
				'kind', 'ntfy',
				'topic', op.platform_specifics->'d'->>'topic'
			)
				|| CASE WHEN nullif(btrim(op.platform_specifics->'d'->>'url'), '') IS NOT NULL
					THEN jsonb_build_object('baseUrl', op.platform_specifics->'d'->>'url')
					ELSE '{}'::jsonb END
				|| CASE WHEN nullif(btrim(op.platform_specifics->'d'->>'priority'), '') IS NOT NULL
					THEN jsonb_build_object('priority', (op.platform_specifics->'d'->>'priority')::int)
					ELSE '{}'::jsonb END
				|| CASE WHEN nullif(btrim(op.platform_specifics->'d'->>'auth_header'), '') IS NOT NULL
					THEN jsonb_build_object('accessToken', op.platform_specifics->'d'->>'auth_header')
					ELSE '{}'::jsonb END
			WHEN 'push_bullet' THEN jsonb_build_object(
				'kind', 'push_bullet',
				'accessToken', op.platform_specifics->'d'->>'api_token'
			)
			WHEN 'push_over' THEN jsonb_build_object(
				'kind', 'push_over',
				'userKey', op.platform_specifics->'d'->>'key'
			)
				|| CASE WHEN nullif(btrim(op.platform_specifics->'d'->>'app_key'), '') IS NOT NULL
					THEN jsonb_build_object('appToken', op.platform_specifics->'d'->>'app_key')
					ELSE '{}'::jsonb END
				|| CASE WHEN nullif(btrim(op.platform_specifics->'d'->>'device'), '') IS NOT NULL
					THEN jsonb_build_object('device', op.platform_specifics->'d'->>'device')
					ELSE '{}'::jsonb END
			WHEN 'push_safer' THEN jsonb_build_object(
				'kind', 'push_safer',
				'key', op.platform_specifics->'d'->>'key'
			)
			WHEN 'telegram' THEN jsonb_build_object(
				'kind', 'telegram',
				'botToken', op.platform_specifics->'d'->>'bot_token',
				'chatId', op.platform_specifics->'d'->>'chat_id'
			)
		END,
		COALESCE(op.is_disabled, false),
		(
			SELECT COALESCE(jsonb_agg(type), '[]'::jsonb)
			FROM (VALUES
				${legacyEventTypeRows(input)}
			) AS legacy_event (event, type)
			WHERE NOT (event = ANY (op.configured_events))
		),
		op.created_on,
		op.created_on
	FROM "old_notification_platform" op
	ON CONFLICT ("id") DO NOTHING;

	GET DIAGNOSTICS rows_inserted = ROW_COUNT;
	${buildReportSql("old_notification_platform -> notification_channel", [{ count: "rows_inserted", message: "row(s) migrated" }])}
END $$;
`;
