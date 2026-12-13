import {
	decodeCollectionFields,
	reservedCollectionFieldKeys,
} from "@ryot-io/contract/modules/collections/fields";
import { collectionRankStep } from "@ryot-io/contract/modules/collections/schemas";
import { parseAppSchemaPropertiesSafe } from "@ryot-io/contract/schema/property-values";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import { Effect, Result, Schema } from "effect";
import type * as SqlConnection from "effect/sql/SqlConnection";

import type { QualifiedSchema } from "./migration-resolution";
import {
	buildAbortOnRowsSql,
	buildAnomalyReportSql,
	buildReportDetailSql,
	buildReportSql,
	buildRequireLegacyTableSql,
	quoteNullableSqlString,
	quoteSqlString,
} from "./shared";

const reservedFieldKeysSql = `ARRAY[${[...reservedCollectionFieldKeys].map(quoteSqlString).join(", ")}]`;

export const buildCollectionToEntityRelationshipMigrationSql = (
	addEntityToCollectionEventSchema: QualifiedSchema,
	memberOfRelationshipSchema: QualifiedSchema,
) => `
DO $$
DECLARE
	events_inserted int;
	relationships_inserted int;
	started_at timestamptz := clock_timestamp();
BEGIN
	${buildRequireLegacyTableSql("collection -> entity", "collection_to_entity")}

	INSERT INTO "relationship" (
		"id",
		"user_id",
		"source_entity_id",
		"target_entity_id",
		"relationship_schema_slug",
		"relationship_schema_plugin_id",
		"properties",
		"created_at"
	)
	SELECT
		md5(cte.id::text || ':member-of'),
		coll_entity.user_id,
		cte.entity_id,
		cte.collection_id,
		${quoteSqlString(memberOfRelationshipSchema.slug)},
		${quoteNullableSqlString(memberOfRelationshipSchema.pluginId)},
		CASE WHEN jsonb_typeof(cte.information) = 'object'
			THEN (cte.information - ${reservedFieldKeysSql})
				|| COALESCE(
					(
						SELECT jsonb_object_agg(information.key || '-field', information.value)
						FROM jsonb_each(cte.information) AS information(key, value)
						WHERE information.key = ANY (${reservedFieldKeysSql})
					),
					'{}'::jsonb
				)
			ELSE '{}'::jsonb
		END || jsonb_build_object('rank',
			(row_number() OVER (PARTITION BY cte.collection_id ORDER BY cte.rank, cte.created_on, cte.id) - 1)
			* least(${collectionRankStep}::numeric, floor(4503599627370495::numeric / count(*) OVER (PARTITION BY cte.collection_id)))),
		cte.created_on
	FROM "collection_to_entity" cte
	INNER JOIN "entity" src_entity ON src_entity.id = cte.entity_id
	INNER JOIN "entity" coll_entity ON coll_entity.id = cte.collection_id
	ON CONFLICT DO NOTHING;

	GET DIAGNOSTICS relationships_inserted = ROW_COUNT;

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
	SELECT
		'collection-membership-added-' || rel.id || '-event-0',
		rel.user_id,
		rel.target_entity_id,
		${quoteSqlString(addEntityToCollectionEventSchema.slug)},
		${quoteNullableSqlString(addEntityToCollectionEventSchema.pluginId)},
		jsonb_build_object(
			'entityId', rel.source_entity_id,
			'relationshipId', rel.id,
			'entitySchemaSlug', src_entity.entity_schema_slug,
			'relationshipProperties', rel.properties
		),
		cte.created_on,
		cte.created_on
	FROM "collection_to_entity" cte
	INNER JOIN "relationship" rel
		ON rel.id = md5(cte.id::text || ':member-of')
		AND rel.relationship_schema_slug = ${quoteSqlString(memberOfRelationshipSchema.slug)}
	INNER JOIN "entity" src_entity ON src_entity.id = rel.source_entity_id
	ON CONFLICT DO NOTHING;

	GET DIAGNOSTICS events_inserted = ROW_COUNT;
	INSERT INTO "upgrade_outcome" (user_id, source_kind, source_id, category, name, status, reason, entity_id)
	SELECT c.user_id, 'membership', membership.id::text, 'link', concat_ws(' · ', c.name, item.name),
		CASE WHEN dest.id IS NULL THEN 'omitted' ELSE 'transferred' END,
		CASE WHEN dest.id IS NULL THEN 'missing' END, dest.target_entity_id
	FROM "collection_to_entity" membership
	JOIN "collection" c ON c.id = membership.collection_id
	LEFT JOIN "entity" item ON item.id = membership.entity_id AND (item.user_id IS NULL OR item.user_id = c.user_id)
	LEFT JOIN "relationship" dest ON dest.id = md5(membership.id::text || ':member-of') AND dest.user_id = c.user_id
	ON CONFLICT DO NOTHING;

	${buildReportSql("collection_to_entity -> relationship", [
		{ count: "relationships_inserted", message: "relationship(s) migrated" },
		{ count: "events_inserted", message: "add event(s) migrated" },
	])}
END $$;
`;

export const buildWatchlistBacklogMigrationSql = (input: {
	mediaPluginId: string;
	mediaEntitySchemaSlugs: ReadonlyArray<string>;
}) => `
DO $$
DECLARE
	rows_inserted int;
	started_at timestamptz := clock_timestamp();
BEGIN
	${buildRequireLegacyTableSql("Watchlist collection -> backlog", "collection")}
	${buildRequireLegacyTableSql("Watchlist collection -> backlog", "collection_to_entity")}

	INSERT INTO "event" (
		"id",
		"user_id",
		"entity_id",
		"event_schema_slug",
		"event_schema_plugin_id",
		"session_entity_id",
		"properties",
		"created_at",
		"occurred_at"
	)
	SELECT
		md5(cte.id::text || ':backlog'),
		coll.user_id,
		cte.entity_id,
		'backlog',
		${quoteSqlString(input.mediaPluginId)},
		CASE WHEN src_entity.entity_schema_slug IN ('show', 'podcast') THEN cte.entity_id END,
		'{}'::jsonb,
		cte.created_on,
		cte.created_on
	FROM "collection_to_entity" cte
	INNER JOIN "collection" coll ON coll.id = cte.collection_id AND coll.name = 'Watchlist'
	INNER JOIN "entity" src_entity ON src_entity.id = cte.entity_id
	WHERE src_entity.entity_schema_plugin_id = ${quoteSqlString(input.mediaPluginId)}
		AND src_entity.entity_schema_slug IN (${input.mediaEntitySchemaSlugs.map(quoteSqlString).join(", ")})
	ON CONFLICT DO NOTHING;

	GET DIAGNOSTICS rows_inserted = ROW_COUNT;
	${buildReportSql("Watchlist collection -> backlog", [{ count: "rows_inserted", message: "event(s) migrated" }])}
END $$;
`;

export const buildMonitoringCollectionMigrationSql = (input: {
	libraryEntitySchema: QualifiedSchema;
	mediaMonitoringRelationshipSchema: QualifiedSchema;
	monitorableEntitySchemaSlugs: ReadonlyArray<string>;
}) => `
DO $$
DECLARE
	rows_inserted int;
	started_at timestamptz := clock_timestamp();
BEGIN
	${buildRequireLegacyTableSql("collection -> entity", "collection")}

	${buildRequireLegacyTableSql("collection -> entity", "collection_to_entity")}

	IF EXISTS (
		SELECT 1
		FROM "collection_to_entity" cte
		INNER JOIN "collection" coll ON coll.id = cte.collection_id AND coll.name = 'Monitoring'
		INNER JOIN "entity" src_entity ON src_entity.id = cte.entity_id
		WHERE src_entity.user_id IS NULL
			AND src_entity.external_id IS NOT NULL
			AND src_entity.provider_id IS NOT NULL
			AND src_entity.entity_schema_slug IN (${input.monitorableEntitySchemaSlugs.map(quoteSqlString).join(", ")})
			AND src_entity.entity_schema_plugin_id IS NOT DISTINCT FROM ${quoteNullableSqlString(input.libraryEntitySchema.pluginId)}
			AND NOT EXISTS (
				SELECT 1
				FROM "entity" library_entity
				WHERE library_entity.user_id = coll.user_id
					AND library_entity.entity_schema_slug = ${quoteSqlString(input.libraryEntitySchema.slug)}
					AND library_entity.entity_schema_plugin_id IS NOT DISTINCT FROM ${quoteNullableSqlString(input.libraryEntitySchema.pluginId)}
					AND library_entity.external_id IS NULL
					AND library_entity.provider_id IS NULL
			)
	) THEN
		RAISE EXCEPTION 'Monitoring collection -> media-monitoring: a user owns a legacy Monitoring collection but has no V2 library entity to attach it to. Library entities are created earlier in this same run, so this is a defect in this migration rather than in the legacy data. Keep the dump and report it; retrying will not change the result.';
	END IF;

	INSERT INTO "relationship" (
		"id",
		"user_id",
		"source_entity_id",
		"target_entity_id",
		"relationship_schema_slug",
		"relationship_schema_plugin_id",
		"properties",
		"created_at"
	)
	SELECT
		md5(cte.id::text || ':media-monitoring'),
		coll.user_id,
		cte.entity_id,
		library_entity.id,
		${quoteSqlString(input.mediaMonitoringRelationshipSchema.slug)},
		${quoteNullableSqlString(input.mediaMonitoringRelationshipSchema.pluginId)},
		'{}'::jsonb,
		cte.created_on
	FROM "collection_to_entity" cte
	INNER JOIN "collection" coll ON coll.id = cte.collection_id AND coll.name = 'Monitoring'
	INNER JOIN "entity" src_entity ON src_entity.id = cte.entity_id
	INNER JOIN "entity" library_entity
		ON library_entity.user_id = coll.user_id
		AND library_entity.entity_schema_slug = ${quoteSqlString(input.libraryEntitySchema.slug)}
		AND library_entity.entity_schema_plugin_id IS NOT DISTINCT FROM ${quoteNullableSqlString(input.libraryEntitySchema.pluginId)}
		AND library_entity.external_id IS NULL
		AND library_entity.provider_id IS NULL
	WHERE src_entity.user_id IS NULL
		AND src_entity.external_id IS NOT NULL
		AND src_entity.provider_id IS NOT NULL
		AND src_entity.entity_schema_slug IN (${input.monitorableEntitySchemaSlugs.map(quoteSqlString).join(", ")})
		AND src_entity.entity_schema_plugin_id IS NOT DISTINCT FROM ${quoteNullableSqlString(input.libraryEntitySchema.pluginId)}
	ON CONFLICT DO NOTHING;

	GET DIAGNOSTICS rows_inserted = ROW_COUNT;
	${buildReportSql("Monitoring collection -> media-monitoring", [{ count: "rows_inserted", message: "relationship(s) migrated" }])}
END $$;
`;

export const buildOwnedCollectionOwnershipMigrationSql = (
	inLibraryRelationshipSchema: QualifiedSchema,
	copyRelationshipSchema: QualifiedSchema,
) => `
DO $$
DECLARE
	rows_updated int;
	dates_dropped int;
	started_at timestamptz := clock_timestamp();
BEGIN
	${buildRequireLegacyTableSql("collection -> entity", "collection")}

	${buildRequireLegacyTableSql("collection -> entity", "collection_to_entity")}

	INSERT INTO "relationship" (
		id, "key", user_id, source_entity_id, target_entity_id,
		relationship_schema_slug, relationship_schema_plugin_id, created_at, properties
	)
	SELECT md5('media-copy:' || rel.id), 'legacy:' || rel.id,
		rel.user_id, rel.target_entity_id, rel.source_entity_id,
		${quoteSqlString(copyRelationshipSchema.slug)}, ${quoteNullableSqlString(copyRelationshipSchema.pluginId)},
		rel.created_at, jsonb_strip_nulls(jsonb_build_object(
			'origin', 'import',
			'legacySources', jsonb_build_array('legacy'),
			'acquiredOn', CASE
				WHEN jsonb_typeof(cte.information -> 'Owned on') = 'string'
					AND pg_input_is_valid(cte.information ->> 'Owned on', 'date')
				THEN to_char((cte.information ->> 'Owned on')::date, 'YYYY-MM-DD')
			END
		))
	FROM "collection_to_entity" cte
	INNER JOIN "collection" coll ON coll.id = cte.collection_id AND coll.name = 'Owned'
	INNER JOIN "relationship" rel ON rel.source_entity_id = cte.entity_id AND rel.user_id = coll.user_id
	WHERE rel.relationship_schema_slug = ${quoteSqlString(inLibraryRelationshipSchema.slug)}
		AND rel.relationship_schema_plugin_id IS NOT DISTINCT FROM ${quoteNullableSqlString(inLibraryRelationshipSchema.pluginId)}
	ON CONFLICT DO NOTHING;

	GET DIAGNOSTICS rows_updated = ROW_COUNT;

	SELECT count(*) INTO dates_dropped
	FROM "collection_to_entity" cte
	INNER JOIN "collection" coll ON coll.id = cte.collection_id AND coll.name = 'Owned'
	WHERE jsonb_typeof(cte.information -> 'Owned on') <> 'null'
		AND btrim(cte.information ->> 'Owned on') <> ''
		AND NOT (
			jsonb_typeof(cte.information -> 'Owned on') = 'string'
			AND pg_input_is_valid(cte.information ->> 'Owned on', 'date')
		);

	${buildReportSql("Owned collection -> media copies", [
		{ count: "rows_updated", message: "copy record(s) created" },
		{ count: "dates_dropped", message: "unreadable Owned on date(s) dropped" },
	])}
END $$;
`;

const ecmaScriptTrimCharactersSql = quoteSqlString(
	"\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff",
);

const trimCollectionFieldSql = (expression: string) =>
	`btrim(${expression}, ${ecmaScriptTrimCharactersSql})`;

const legacyTemplateFieldsSql = `
	SELECT
		collection.id AS collection_id,
		field.position,
		CASE WHEN field.element->>'name' = ANY (${reservedFieldKeysSql})
			THEN (field.element->>'name') || '-field'
			ELSE field.element->>'name'
		END AS key,
		${trimCollectionFieldSql("field.element->>'name'")} AS label,
		COALESCE(NULLIF(${trimCollectionFieldSql("field.element->>'description'")}, ''), ${trimCollectionFieldSql("field.element->>'name'")}) AS description,
		field.element->>'lot' AS lot,
		COALESCE((field.element->>'required')::boolean, false) AS required,
		NULLIF(${trimCollectionFieldSql("field.element->>'default_value'")}, '') AS default_value,
		(
			SELECT jsonb_agg(choice.value ORDER BY choice.first_position)
			FROM (
				SELECT ${trimCollectionFieldSql("option.value")} AS value, min(option.position) AS first_position
				FROM jsonb_array_elements_text(
					CASE WHEN jsonb_typeof(field.element->'possible_values') = 'array'
						THEN field.element->'possible_values'
						ELSE '[]'::jsonb
					END
				) WITH ORDINALITY AS option(value, position)
				WHERE ${trimCollectionFieldSql("option.value")} <> ''
				GROUP BY ${trimCollectionFieldSql("option.value")}
			) choice
		) AS choices
	FROM "collection" collection
	CROSS JOIN LATERAL jsonb_array_elements(
		CASE WHEN jsonb_typeof(collection.information_template) = 'array'
			THEN collection.information_template
			ELSE '[]'::jsonb
		END
	) WITH ORDINALITY AS field(element, position)
`;

const legacyTemplateFieldSql = `
	jsonb_build_object('key', field.key, 'label', field.label, 'description', field.description, 'required', field.required)
	|| CASE
		WHEN field.lot = 'StringArray'
			THEN '{"type": "text-list"}'::jsonb
				|| CASE WHEN field.choices IS NOT NULL
					THEN jsonb_build_object('suggestions', field.choices)
					ELSE '{}'::jsonb
				END
		WHEN field.lot = 'Number'
			THEN '{"type": "number"}'::jsonb
				|| CASE WHEN field.default_value ~ '^-?[0-9]+(\\.[0-9]+)?$'
					THEN CASE WHEN abs(field.default_value::numeric) <= ${Number.MAX_VALUE}
						THEN jsonb_build_object('defaultValue', field.default_value::numeric)
						ELSE '{}'::jsonb END
					ELSE '{}'::jsonb
				END
		WHEN field.lot = 'Boolean'
			THEN '{"type": "boolean"}'::jsonb
				|| CASE WHEN lower(field.default_value) IN ('true', 'false')
					THEN jsonb_build_object('defaultValue', lower(field.default_value)::boolean)
					ELSE '{}'::jsonb
				END
		WHEN field.lot = 'Date'
			THEN '{"type": "date"}'::jsonb
				|| CASE WHEN field.default_value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
					AND pg_input_is_valid(field.default_value, 'date')
					THEN jsonb_build_object('defaultValue', field.default_value)
					ELSE '{}'::jsonb
				END
		WHEN field.lot = 'DateTime'
			THEN '{"type": "datetime"}'::jsonb
				|| CASE WHEN field.default_value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$'
					AND pg_input_is_valid(field.default_value, 'timestamptz')
					THEN jsonb_build_object('defaultValue', field.default_value)
					ELSE '{}'::jsonb
				END
		ELSE '{"type": "text"}'::jsonb
			|| CASE WHEN field.choices IS NOT NULL
				THEN jsonb_build_object('suggestions', field.choices)
				ELSE '{}'::jsonb
			END
			|| CASE WHEN field.default_value IS NOT NULL
				THEN jsonb_build_object('defaultValue', field.default_value)
				ELSE '{}'::jsonb
			END
	END
`;

export const buildCollectionEntityMigrationSql = (entitySchema: QualifiedSchema) => `
DO $$
DECLARE
	rows_inserted int;
	invalid_name_count int;
	invalid_name_sample text;
	duplicate_rec record;
	suffix_number int;
	candidate_name text;
	renamed_count int;
	renamed_report_seq int;
	suggested_field_count int;
	suggested_field_sample text;
	started_at timestamptz := clock_timestamp();
BEGIN
	${buildRequireLegacyTableSql("collection -> entity", "collection")}

	${buildAbortOnRowsSql({
		countVariable: "invalid_name_count",
		sampleVariable: "invalid_name_sample",
		source: `
			SELECT collection.id AS label
			FROM "collection" collection
			WHERE btrim(collection.name) = ''
		`,
		message:
			"collection -> entity: % collection(s) have a blank name: %. V2 collections need a name. Rename those collections in the V1 database, then start the server again.",
	})}
	${buildAbortOnRowsSql({
		countVariable: "suggested_field_count",
		sampleVariable: "suggested_field_sample",
		source: `
			SELECT field.collection_id || ':' || field.position::text AS label
			FROM (${legacyTemplateFieldsSql}) field
			WHERE field.choices IS NOT NULL AND field.lot NOT IN ('String', 'StringArray')
		`,
		message:
			"collection -> entity: % collection information template field(s) list possible values on a field that is not text: %. V2 offers suggested values only on text fields. Remove the possible values or change those fields to text in the V1 collection settings, then start the server again.",
	})}

	CREATE TEMP TABLE _legacy_collection_names ON COMMIT DROP AS
	SELECT collection.id, collection.user_id, collection.name AS legacy_name,
		btrim(collection.name) AS trimmed_name, btrim(collection.name) AS name,
		first_value(collection.id) OVER same_name AS kept_id,
		row_number() OVER same_name AS position
	FROM "collection" collection
	WINDOW same_name AS (
		PARTITION BY collection.user_id, btrim(collection.name)
		ORDER BY collection.created_on, collection.id
	);

	FOR duplicate_rec IN
		SELECT id, user_id, trimmed_name FROM _legacy_collection_names
		WHERE position > 1
		ORDER BY user_id, trimmed_name, position
	LOOP
		suffix_number := 2;
		LOOP
			candidate_name := duplicate_rec.trimmed_name || ' (' || suffix_number || ')';
			EXIT WHEN NOT EXISTS (
				SELECT 1 FROM _legacy_collection_names taken
				WHERE taken.user_id = duplicate_rec.user_id AND taken.name = candidate_name
			);
			suffix_number := suffix_number + 1;
		END LOOP;
		UPDATE _legacy_collection_names SET name = candidate_name WHERE id = duplicate_rec.id;
	END LOOP;

	${buildAnomalyReportSql({
		phase: "collection -> entity",
		countVariable: "renamed_count",
		seqVariable: "renamed_report_seq",
		code: "collection-name-duplicate-renamed",
		source: "_legacy_collection_names renamed WHERE renamed.position > 1",
		message:
			"Some collections were renamed because another collection of the same user has the same name once surrounding whitespace is trimmed, and V2 collection names are unique per user. The earliest collection keeps the name; each renamed collection is listed below.",
		detail: buildReportDetailSql({
			key: "renamed.id",
			label: "renamed.name",
			sentence: `format('Another collection of this user is also named "%s", so this one is now named "%s".', renamed.trimmed_name, renamed.name)`,
			provenance: [
				["Collection", "renamed.id"],
				["User", "renamed.user_id"],
				["Legacy name", "to_jsonb(renamed.legacy_name)"],
				["Name kept by", "renamed.kept_id"],
			],
		}),
	})}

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
		"updated_at"
	)
	SELECT
		collection.id,
		NULL,
		names.name,
		collection.created_on,
		NULL,
		collection.user_id,
		(
			CASE WHEN collection.description IS NOT NULL
				THEN jsonb_build_object('description', collection.description)
				ELSE '{}'::jsonb
			END
		)
		||
		(
			jsonb_build_object('membershipFields', COALESCE(template.fields, '[]'::jsonb))
		),
		${quoteSqlString(entitySchema.slug)},
		${quoteNullableSqlString(entitySchema.pluginId)},
		NULL,
		collection.last_updated_on
	FROM "collection"
	INNER JOIN _legacy_collection_names names ON names.id = collection.id
	LEFT JOIN LATERAL (
		SELECT jsonb_agg(${legacyTemplateFieldSql} ORDER BY field.position) AS fields
		FROM (${legacyTemplateFieldsSql}) field
		WHERE field.collection_id = collection.id
	) template ON true
	ON CONFLICT ("id") DO NOTHING;

	GET DIAGNOSTICS rows_inserted = ROW_COUNT;
	INSERT INTO "upgrade_outcome" (user_id, source_kind, source_id, category, name, status, reason, entity_id)
	SELECT src.user_id, 'collection', src.id, 'list', src.name,
		CASE WHEN dest.id IS NULL THEN 'omitted' ELSE 'transferred' END,
		CASE WHEN dest.id IS NULL THEN 'missing' END, dest.id
	FROM "collection" src
	LEFT JOIN "entity" dest ON dest.id = src.id AND dest.user_id = src.user_id
	ON CONFLICT DO NOTHING;

	${buildReportSql("collection -> entity", [{ count: "rows_inserted", message: "row(s) migrated" }])}
END $$;
`;

const MigratedCollection = Schema.Struct({ id: Schema.String, properties: Schema.Unknown });

/**
 * Fails when a migrated collection's properties or member fields are ones the collection service
 * would reject, using the checks it applies.
 */
export const requireValidMigratedCollections = Effect.fn("requireValidMigratedCollections")(
	function* (connection: SqlConnection.Connection) {
		const collectionSchema = kernelDefinitionSource().entitySchemas.find(
			({ slug }) => slug === "collection",
		);
		if (collectionSchema === undefined) {
			return yield* Effect.die(
				new Error("collection -> entity: the kernel collection schema is missing"),
			);
		}
		const rows = yield* connection
			.execute(
				`SELECT entity.id, entity.properties FROM "entity" entity INNER JOIN "collection" legacy ON legacy.id = entity.id ORDER BY entity.id`,
				[],
				undefined,
			)
			.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(MigratedCollection))));
		const invalid = rows.flatMap(({ id, properties }) => {
			const parsed = parseAppSchemaPropertiesSafe({
				properties,
				kind: "Collection",
				propertiesSchema: collectionSchema.propertiesSchema,
			});
			if (!parsed.success) {
				return [`${id} (${parsed.issues.map(({ message }) => message).join("; ")})`];
			}
			return Result.isFailure(decodeCollectionFields(parsed.data["membershipFields"]))
				? [`${id} (member fields)`]
				: [];
		});
		if (invalid.length > 0) {
			return yield* Effect.die(
				new Error(
					`collection -> entity: ${invalid.length} collection(s) cannot be represented in V2: ${invalid.join(", ")}. Member fields need a non-blank name and keys that stay unique after reserved names gain a "-field" suffix. Rename, merge or remove those fields in the V1 collection settings, then start the server again.`,
				),
			);
		}
		return yield* Effect.void;
	},
);
