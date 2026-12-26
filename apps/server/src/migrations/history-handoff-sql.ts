import { quoteSqlString } from "./shared";

export const historyHandoffTable = "legacy_history_handoff";

export const isoUtcSql = (timestamp: string) =>
	`to_char((${timestamp}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

// The Media history episode an unresolved position names, from its `kind`, `requested_season` and
// `requested_episode`.
export const episodeLocatorSql = (alias: string) => `CASE WHEN ${alias}.kind = 'show'
	THEN jsonb_build_object('type', 'show', 'seasonNumber', ${alias}.requested_season::numeric,
		'episodeNumber', ${alias}.requested_episode::numeric)
	ELSE jsonb_build_object('type', 'podcast', 'episodeNumber', ${alias}.requested_episode::numeric) END`;

// `candidates` yields `legacy_record_id`, `user_id`, `parent_entity_id` and a Media history `event`
// for records whose parent lacks the episode or season they name. Those on a global provider parent
// stay in `stagedTable` for the phase's reports and in the handoff table until their import runs are
// admitted; a disabled user's runs wait until the user is enabled. Clearing `populated_at` makes that
// import's population an initial one, which fetches the parent's current episode list from its provider.
export const buildHistoryHandoffStagingSql = (input: {
	candidates: string;
	stagedTable: string;
	kind: "seen" | "review";
}) => `
	CREATE TABLE IF NOT EXISTS "${historyHandoffTable}" (
		"legacy_kind" text NOT NULL,
		"legacy_record_id" text NOT NULL,
		"user_id" text NOT NULL,
		"plugin_id" text NOT NULL,
		"parent_entity_id" text NOT NULL,
		"title" text NOT NULL,
		"external_id" text NOT NULL,
		"provider_slug" text NOT NULL,
		"entity_schema_slug" text NOT NULL,
		"event" jsonb NOT NULL,
		PRIMARY KEY ("legacy_kind", "legacy_record_id")
	);

	CREATE TEMP TABLE ${input.stagedTable} ON COMMIT DROP AS
	SELECT
		candidate.legacy_record_id, candidate.user_id, candidate.event,
		parent.id AS parent_entity_id, parent.name AS title, parent.external_id,
		parent.entity_schema_slug, parent.entity_schema_plugin_id AS plugin_id,
		provider.slug AS provider_slug
	FROM (${input.candidates}) candidate
	INNER JOIN "entity" parent ON parent.id = candidate.parent_entity_id
		AND parent.user_id IS NULL AND parent.external_id IS NOT NULL
	INNER JOIN "sandbox_provider" provider ON provider.id = parent.provider_id;

	INSERT INTO "${historyHandoffTable}" (
		"legacy_kind", "legacy_record_id", "user_id", "plugin_id", "parent_entity_id", "title",
		"external_id", "provider_slug", "entity_schema_slug", "event"
	)
	SELECT ${quoteSqlString(input.kind)}, legacy_record_id, user_id, plugin_id, parent_entity_id,
		title, external_id, provider_slug, entity_schema_slug, event
	FROM ${input.stagedTable}
	ON CONFLICT DO NOTHING;

	UPDATE "entity" SET "populated_at" = NULL
	WHERE "populated_at" IS NOT NULL
		AND "id" IN (SELECT parent_entity_id FROM ${input.stagedTable});
`;

export const historyOutcomeSql = (kind: "seen" | "review") => {
	const seen = kind === "seen";
	return `
INSERT INTO "upgrade_outcome" (user_id,source_kind,source_id,category,name,status,reason,entity_id,event_id)
SELECT s.user_id,'${kind}',s.id,'${seen ? "activity" : "review"}',
concat_ws(' · ',parent.name,'S'||(s.show_extra_information->>'season'),'E'||coalesce(s.show_extra_information->>'episode',s.podcast_extra_information->>'episode')),
CASE WHEN h.legacy_record_id IS NOT NULL THEN 'pending'
WHEN destination.id IS NULL THEN 'omitted'
${seen ? "WHEN unresolved.legacy_record_id IS NOT NULL THEN 'attention'" : ""}
ELSE 'transferred' END,
CASE WHEN h.legacy_record_id IS NOT NULL THEN 'waiting'
WHEN destination.id IS NULL THEN 'missing'
${seen ? "WHEN unresolved.legacy_record_id IS NOT NULL THEN 'partial'" : ""} END,
coalesce(destination.entity_id,parent.id),destination.id
FROM "${kind}" s JOIN "user" account ON account.id=s.user_id
LEFT JOIN "entity" parent ON parent.id=s.${seen ? "metadata_id" : "entity_id"} AND (parent.user_id IS NULL OR parent.user_id=s.user_id)
LEFT JOIN "legacy_history_handoff" h ON h.legacy_kind='${kind}' AND h.legacy_record_id=s.id AND h.user_id=s.user_id
${
	seen
		? `LEFT JOIN _seen_unresolved_positions unresolved ON unresolved.legacy_record_id=s.id AND unresolved.user_id=s.user_id
LEFT JOIN (
 SELECT DISTINCT ON (e.user_id,e.properties->>'sourceRun') e.user_id,e.properties->>'sourceRun' AS source_run,e.id,e.entity_id
 FROM _legacy_seen_events e JOIN "event" committed ON committed.id=e.id AND committed.user_id=e.user_id AND committed.entity_id=e.entity_id
 ORDER BY e.user_id,e.properties->>'sourceRun',e.event_schema_slug='progress',e.id
) destination ON destination.user_id=s.user_id AND destination.source_run='seen:'||s.id`
		: `LEFT JOIN "event" destination ON destination.id=s.id AND destination.user_id=s.user_id AND destination.event_schema_slug='review'`
}
ON CONFLICT DO NOTHING;
`;
};
