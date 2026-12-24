import type { EnrichmentOperation } from "@ryot-io/contract/modules/entities/schemas";
import type { AccessClass } from "@ryot-io/contract/oauth";
import type { WeekDay } from "@ryot-io/i18n/locale";
import {
	type CatalogField,
	type CatalogTable,
	type CatalogTableName,
	type catalogTables,
	getCatalogTable,
	jsonElementsTable,
	type RyotQLAudience,
	SOURCE_ENTITY_TABLE_PREFIX,
	sourceEntityTable,
} from "@ryot-io/ryotql/catalog";
import { sql } from "drizzle-orm";

import { API_KEY_SCOPES_PERMISSION } from "#modules/accounts/auth/api-key-scopes";
import type { DefinitionReadContext } from "#modules/definitions/read-context";
import { applicableEnrichmentRequest } from "#modules/entities/enrichment/applicable-request";
import { providerDeclaresInputs } from "#modules/entities/provider-inputs";
import { pluginNeedsUpdate } from "#modules/plugins/builds/rebuild-queue";
import { ingestionReadinessMetadataSql } from "#modules/plugins/catalog/readiness-projection";
import { pluginCatalogVersion } from "#modules/plugins/catalog/version";
import type {
	PluginSchemaScope,
	ScriptPluginRevision,
} from "#modules/scripts/authorization/principal";
import { collectionRankSql } from "#platform/db/collection-order";
import { entityEnrichmentRequest } from "#schema/tables/enrichment";

import { ingestionActivitiesSql, ingestionSummarySql } from "./ingestion-projection";

/** An authority scope resolved for execution with the owner's preferences. */
export type RyotQLExecutionScope = RyotQLAuthorityScope & { readonly weekStart: WeekDay };

/**
 * A table's source. Its `join` follows the table wherever the table enters a `FROM`, under
 * `sourceJoinAlias(alias)`, and supplies the fields that name one of its columns as `joined`.
 */
type CatalogSource = (context: {
	readonly alias: string;
	readonly source: SqlFragment;
	readonly userId: null | string;
	readonly fields: ReadonlySet<string>;
	readonly relation: (name: string) => SqlFragment;
}) => {
	readonly from: SqlFragment;
	readonly join?: SqlFragment;
	readonly ctes: Readonly<Record<string, SqlFragment>>;
};

export const sourceJoinAlias = (alias: string) => `${alias}_joined`;

/** The authority a query runs under, as callers supply it. */
export type RyotQLAuthorityScope = (
	| UserExecutionScope
	| PluginExecutionScope
	| { readonly type: "admin"; readonly restricted?: boolean }
) & {
	readonly cursorIdentity?: string;
	readonly sourceRevisions?: Readonly<Record<string, number>>;
	/** Each source entity table's compiled subject selection, yielding `entity_id` and `rank`. */
	readonly sourceSelections?: Readonly<Record<string, SqlFragment>>;
	readonly presentationRevisions?: undefined | Readonly<Record<string, string>>;
};

type SqlFragment = ReturnType<typeof sql>;

type PhysicalCatalogField = CatalogField & FieldBinding;

type CatalogFieldContext = {
	readonly sqlAlias: string;
	readonly restricted?: boolean;
	readonly userId?: null | string;
	readonly language: null | string;
};

type FieldBinding = {
	readonly column?: string;
	/** The column of the table source's `join` that supplies the field once that join follows it. */
	readonly joined?: string;
	readonly resolve: (context: CatalogFieldContext) => SqlFragment;
	/**
	 * Compiles `eq` or `neq` against a text literal from the row's columns instead of the resolved
	 * value, for a row that is present. It may yield null where SQL comparisons would.
	 */
	readonly compareText?: (
		context: CatalogFieldContext,
		operator: "eq" | "neq",
		value: string,
	) => SqlFragment;
};

const noCtes: Readonly<Record<string, SqlFragment>> = {};

export type PhysicalCatalogTable = CatalogTable<PhysicalCatalogField> & {
	readonly relation: string;
	readonly source?: CatalogSource;
	readonly policies: CatalogPolicies;
};

type LogicalTable<Name extends CatalogTableName> = (typeof catalogTables)[Name];

type CatalogPolicies = {
	readonly [Audience in keyof PolicyByAudience]?: PolicyByAudience[Audience];
};

type PolicyByAudience = {
	readonly user: CatalogUserPolicy;
	readonly plugin: CatalogPluginPolicy;
	readonly admin: { readonly type: "all" };
};

type PluginOwnedRows = {
	/** SQL over the relation's columns naming the plugin that owns a row; null for kernel rows. */
	readonly plugin?: string;
};

type PluginExecutionScope = PluginSchemaScope & {
	readonly type: "plugin";
	readonly pluginId: ScriptPluginRevision["id"];
	readonly packageId: ScriptPluginRevision["packageId"];
	readonly pluginRevisionId: ScriptPluginRevision["revisionId"];
};

type TableBinding<Name extends CatalogTableName> = {
	readonly relation: string;
	readonly source?: CatalogSource;
	readonly fields: { readonly [Field in keyof LogicalTable<Name>["fields"]]: FieldBinding };
	readonly policies: {
		readonly [
			Audience in keyof PolicyByAudience & keyof LogicalTable<Name>["visibility"]
		]: PolicyByAudience[Audience];
	};
};

type CatalogPluginPolicy =
	| { readonly type: "eventDefinition" }
	| { readonly where: string; readonly column: string; readonly type: "parentEntity" }
	| {
			readonly type: "schemaDefinition";
			readonly kind: "event" | "entity" | "signal" | "relationship";
	  }
	| {
			readonly column: string;
			readonly ownerColumn: string;
			readonly globalOnly: boolean;
			readonly type: "discriminator";
			readonly ownership: "entitySchemaSlugs" | "relationshipSchemaSlugs";
	  };

type UserExecutionScope = {
	readonly type: "user";
	readonly userId: string;
	/** The reader is an app-store client; see `restrictedEntitySchema`. */
	readonly restricted?: boolean;
	readonly entitySources?: false;
	readonly language: null | string;
	readonly audience: RyotQLAudience;
	readonly accessClass: AccessClass;
	/** When set, rows other plugins own are unreadable. */
	readonly plugins?: undefined | ReadonlyArray<string>;
	readonly definitionContext?: undefined | DefinitionReadContext;
};

type CatalogUserPolicy =
	| { readonly type: "public" }
	| { readonly type: "self"; readonly column: string }
	| (PluginOwnedRows & {
			readonly type: "owned";
			readonly column: string;
			readonly where?: string;
			/** Rows are entities, unreadable once the reader or the administrator hides them. */
			readonly hideable?: true;
			readonly includeGlobal: boolean;
	  })
	| (PluginOwnedRows & {
			readonly column: string;
			readonly where?: string;
			readonly type: "parentOwned";
			readonly parentTable: string;
			readonly parentColumn: string;
			readonly includeGlobal?: boolean;
			/** The parent is an entity whose rows a restricted reader cannot see when it is restricted. */
			readonly restrictedParent?: true;
			readonly parentOwnerColumn: string;
	  });

const bindTable = (
	logical: CatalogTable,
	binding: {
		readonly relation: string;
		readonly source?: CatalogSource;
		readonly policies: CatalogPolicies;
		readonly fields: Readonly<Record<string, FieldBinding>>;
	},
): PhysicalCatalogTable => ({
	...logical,
	policies: binding.policies,
	relation: binding.relation,
	...(binding.source ? { source: binding.source } : {}),
	fields: Object.fromEntries(
		Object.entries(logical.fields).map(([name, field]) => {
			const fieldBinding = binding.fields[name];
			if (!fieldBinding) {
				throw new Error(`Catalog field '${name}' has no physical binding`);
			}
			return [name, { ...field, ...fieldBinding }];
		}),
	),
});

const column = (name: string): FieldBinding => ({
	column: name,
	resolve: ({ sqlAlias }) => sql`${sql.raw(sqlAlias)}.${sql.identifier(name)}`,
});

const textArrayField = (name: string): FieldBinding => ({
	resolve: ({ sqlAlias }) => sql`to_jsonb(${sql.raw(sqlAlias)}.${sql.identifier(name)})`,
});

const installationPackageId: FieldBinding = {
	resolve: ({ sqlAlias }) =>
		sql.raw(
			`(SELECT plugin.package_id FROM plugin_installation installation INNER JOIN plugin ON plugin.id = installation.plugin_id WHERE installation.id = ${sqlAlias}.plugin_installation_id)`,
		),
};

const installationPlugin = (relation: string) =>
	`(SELECT installation.plugin_id FROM plugin_installation installation WHERE installation.id = ${relation}.plugin_installation_id)`;

const pluginRevisionField = (revisionColumn: string, expression: string): FieldBinding => ({
	resolve: ({ sqlAlias }) =>
		sql.raw(
			`(SELECT ${expression} FROM plugin_revision revision WHERE revision.id = ${sqlAlias}.${revisionColumn})`,
		),
});

const pluginActiveRevisionField = (expression: string) =>
	pluginRevisionField("active_revision_id", expression);

const pluginMessageField = (key: "name" | "description"): FieldBinding => ({
	resolve: ({ sqlAlias }) =>
		sql.raw(
			`(SELECT jsonb_build_object('namespace', ${sqlAlias}.id, 'key', revision.${key} ->> 'key') FROM plugin_revision revision WHERE revision.id = ${sqlAlias}.active_revision_id)`,
		),
});

const ownershipComparisons = (owner: SqlFragment, userId: null | string) => ({
	global: { eq: sql`${owner} IS NULL`, neq: sql`${owner} IS NOT NULL` },
	own:
		userId === null
			? { eq: sql`false`, neq: sql`true` }
			: { eq: sql`${owner} = ${userId}`, neq: sql`(${owner} IS NULL OR ${owner} <> ${userId})` },
	user:
		userId === null
			? { neq: sql`${owner} IS NULL`, eq: sql`${owner} IS NOT NULL` }
			: { eq: sql`${owner} <> ${userId}`, neq: sql`(${owner} IS NULL OR ${owner} = ${userId})` },
});

const rowOwnership: FieldBinding = {
	compareText: ({ userId, sqlAlias }, operator, value) => {
		const comparisons = ownershipComparisons(sql.raw(`${sqlAlias}.user_id`), userId ?? null);
		if (value === "global" || value === "own" || value === "user") {
			return comparisons[value][operator];
		}
		return operator === "eq" ? sql`false` : sql`true`;
	},
	resolve: ({ userId, sqlAlias }) => {
		const owner = sql.raw(`${sqlAlias}.user_id`);
		const own = userId ? sql` WHEN ${owner} = ${userId} THEN 'own'` : sql``;
		// A left join that matched no row leaves the owner null without the row being global.
		return sql`(CASE WHEN ${sql.raw(`${sqlAlias}.id`)} IS NULL THEN NULL WHEN ${owner} IS NULL THEN 'global'${own} ELSE 'user' END)`;
	},
};

/** The restriction of the entity row at `alias` that applies to `userId`, or null. */
export const restrictedEntitySchema = (alias: string, userId: string) =>
	sql`(SELECT s.restriction FROM user_entity_schema s WHERE s.user_id = ${userId} AND s.plugin_id = ${sql.raw(`${alias}.entity_schema_plugin_id`)} AND s.slug = ${sql.raw(`${alias}.entity_schema_slug`)} AND s.restriction IS NOT NULL AND ${sql.raw(`${alias}.properties`)} -> (s.restriction ->> 'property') = 'true'::jsonb LIMIT 1)`;

/** Resolves `unrestricted` for other readers, and `restricted` given the row's restriction otherwise. */
const restrictable =
	(
		unrestricted: (context: CatalogFieldContext) => SqlFragment,
		restricted: (context: CatalogFieldContext, restriction: SqlFragment) => SqlFragment,
	) =>
	(context: CatalogFieldContext) =>
		context.restricted && context.userId
			? restricted(context, restrictedEntitySchema(context.sqlAlias, context.userId))
			: unrestricted(context);

const translatedEntityName = ({ language, sqlAlias }: CatalogFieldContext) =>
	language === null
		? sql.raw(`${sqlAlias}.name`)
		: sql`COALESCE((SELECT translation.name FROM entity_translation translation WHERE translation.entity_id = ${sql.raw(`${sqlAlias}.id`)} AND translation.language = ${language} AND translation.source_content_generation = ${sql.raw(`${sqlAlias}.content_generation`)}), ${sql.raw(`${sqlAlias}.name`)})`;

const translatedEntityProperties = ({ language, sqlAlias }: CatalogFieldContext) =>
	language === null
		? sql.raw(`${sqlAlias}.properties`)
		: sql`${sql.raw(`${sqlAlias}.properties`)} || COALESCE((SELECT translation.properties FROM entity_translation translation WHERE translation.entity_id = ${sql.raw(`${sqlAlias}.id`)} AND translation.language = ${language} AND translation.source_content_generation = ${sql.raw(`${sqlAlias}.content_generation`)}), '{}'::jsonb)`;

const primaryProviderAssets = ({ sqlAlias }: CatalogFieldContext) => sql`(
	select jsonb_build_object(
		'first', jsonb_agg(art.asset order by art.position) -> 0,
		'byPurpose', jsonb_object_agg(art.purpose, art.asset)
	)
	from entity_provider_asset art
	where art.entity_id = ${sql.raw(`${sqlAlias}.id`)} and art.published and art.is_primary
	having count(*) > 0
)`;

const localizedEntityName: FieldBinding = {
	resolve: restrictable(
		translatedEntityName,
		(context, restriction) =>
			sql`(CASE WHEN ${restriction} IS NULL THEN ${translatedEntityName(context)} ELSE '' END)`,
	),
};

const localizedEntityProperties: FieldBinding = {
	resolve: restrictable(
		translatedEntityProperties,
		(context, restriction) =>
			sql`(CASE WHEN ${restriction} IS NULL THEN ${translatedEntityProperties(context)} ELSE COALESCE((SELECT jsonb_object_agg(kept.key, kept.value) FROM jsonb_each(${sql.raw(`${context.sqlAlias}.properties`)}) kept WHERE COALESCE(${restriction} -> 'retainedProperties', '[]'::jsonb) ? kept.key), '{}'::jsonb) END)`,
	),
};

const entityRestriction: FieldBinding = {
	resolve: restrictable(
		() => sql`NULL::jsonb`,
		(_, restriction) => sql`(${restriction} -> 'label')`,
	),
};

const providerSubject = (sqlAlias: string) => ({
	providerId: sql.raw(`${sqlAlias}.provider_id`),
	entitySchemaSlug: sql.raw(`${sqlAlias}.entity_schema_slug`),
});

const enrichmentWorkState = (
	context: CatalogFieldContext,
	operation: EnrichmentOperation,
	related = false,
) => {
	const entityColumn = (name: string) => sql.raw(`${context.sqlAlias}.${name}`);
	const applicable = applicableEnrichmentRequest(
		{
			id: entityColumn("id"),
			userId: entityColumn("user_id"),
			...providerSubject(context.sqlAlias),
			externalId: entityColumn("external_id"),
			assetGeneration: entityColumn("asset_generation"),
			contentGeneration: entityColumn("content_generation"),
			entitySchemaPluginId: entityColumn("entity_schema_plugin_id"),
		},
		{
			operation,
			language: context.language,
			requester: context.userId ?? null,
			...(related ? { level: "full" as const } : {}),
		},
	);
	return sql`coalesce((select coalesce(shared.state, ${entityEnrichmentRequest.state})
		from ${entityEnrichmentRequest}
		left join ${entityEnrichmentRequest} shared on shared.id = ${entityEnrichmentRequest.joinedTo}
		where ${applicable}
		order by ${entityEnrichmentRequest.sequence} desc limit 1), 'idle')`;
};

const entityTranslationStatus: FieldBinding = {
	resolve: (context) => {
		const { language, sqlAlias } = context;
		if (language === null) {
			return sql`jsonb_build_object('availability', 'none', 'state', 'idle')`;
		}
		const id = sql.raw(`${sqlAlias}.id`);
		const providerId = sql.raw(`${sqlAlias}.provider_id`);
		const populatedAt = sql.raw(`${sqlAlias}.populated_at`);
		const canonicalLanguage = sql`(SELECT provider.information ->> 'canonicalLanguage' FROM sandbox_provider provider WHERE provider.id = ${providerId})`;
		const sourceGeneration = sql.raw(`${sqlAlias}.content_generation`);
		const supported = providerDeclaresInputs(providerSubject(sqlAlias), "translate");
		const applicable = sql`${providerId} is not null and ${canonicalLanguage} is not null and ${canonicalLanguage} <> ${language} and ${populatedAt} is not null and ${supported}`;
		const availability = sql`CASE
			WHEN ${providerId} IS NULL THEN 'none'
			WHEN ${canonicalLanguage} IS NULL THEN 'none'
			WHEN ${canonicalLanguage} = ${language} THEN 'none'
			WHEN ${populatedAt} IS NULL THEN 'none'
			WHEN NOT ${supported} THEN 'none'
			WHEN NOT EXISTS (SELECT 1 FROM entity_translation translation WHERE translation.entity_id = ${id} AND translation.language = ${language} AND translation.source_content_generation = ${sourceGeneration}) THEN 'missing'
			WHEN (SELECT translation.name IS NULL AND (translation.properties IS NULL OR translation.properties = '{}'::jsonb) FROM entity_translation translation WHERE translation.entity_id = ${id} AND translation.language = ${language} AND translation.source_content_generation = ${sourceGeneration}) THEN 'none'
			ELSE 'complete'
		END`;
		return sql`jsonb_build_object('availability', ${availability}, 'state', case when ${applicable} then ${enrichmentWorkState(context, "translation")} else 'idle' end)`;
	},
};

const entityAssetStatus: FieldBinding = {
	resolve: (context) => {
		const entityColumn = (name: string) => sql.raw(`${context.sqlAlias}.${name}`);
		const applicable = sql`(${entityColumn("external_id")} is not null and ${entityColumn("populated_at")} is not null
			and ${providerDeclaresInputs(providerSubject(context.sqlAlias), "assets")})`;
		const availability = sql`CASE
			WHEN ${entityColumn("complete_asset_generation")} = ${entityColumn("asset_generation")} THEN 'complete'
			WHEN EXISTS (SELECT 1 FROM entity_provider_asset asset WHERE asset.entity_id = ${entityColumn("id")} AND asset.published) THEN 'partial'
			ELSE 'missing'
		END`;
		return sql`(case when ${applicable}
			then jsonb_build_object('availability', ${availability}, 'state', ${enrichmentWorkState(context, "assets")})
			else jsonb_build_object('availability', 'none', 'state', 'idle') end)`;
	},
};

const entityPopulationStatus: FieldBinding = {
	resolve: (context) => {
		const { sqlAlias } = context;
		const providerId = sql.raw(`${sqlAlias}.provider_id`);
		const externalId = sql.raw(`${sqlAlias}.external_id`);
		const populatedAt = sql.raw(`${sqlAlias}.populated_at`);
		const availability = sql`CASE
			WHEN ${populatedAt} IS NOT NULL THEN 'complete'
			WHEN ${providerId} IS NULL OR ${externalId} IS NULL THEN 'none'
			WHEN ${sql.raw(`${sqlAlias}.properties`)} <> '{}'::jsonb THEN 'partial'
			ELSE 'missing'
		END`;
		return sql`jsonb_build_object('availability', ${availability}, 'state', ${enrichmentWorkState(context, "population")})`;
	},
};

const entityRelatedPopulationStatus: FieldBinding = {
	resolve: (context) => {
		const { sqlAlias } = context;
		const providerId = sql.raw(`${sqlAlias}.provider_id`);
		const externalId = sql.raw(`${sqlAlias}.external_id`);
		const relatedPopulatedAt = sql.raw(`${sqlAlias}.related_populated_at`);
		const schemaSlug = sql.raw(`${sqlAlias}.entity_schema_slug`);
		const populated = sql`(exists (select 1 from sandbox_provider provider
			where provider.id = ${providerId} and provider.root_entity_schema_slug = ${schemaSlug})
			or ${providerDeclaresInputs(providerSubject(sqlAlias), "related")})`;
		const availability = sql`CASE
			WHEN ${providerId} IS NULL OR ${externalId} IS NULL THEN 'none'
			WHEN NOT ${populated} THEN 'none'
			WHEN ${relatedPopulatedAt} IS NOT NULL THEN 'complete'
			WHEN exists (select 1 from relationship related where related.user_id is not distinct from ${sql.raw(`${sqlAlias}.user_id`)} and (related.source_entity_id = ${sql.raw(`${sqlAlias}.id`)} or related.target_entity_id = ${sql.raw(`${sqlAlias}.id`)})) THEN 'partial'
			ELSE 'missing'
		END`;
		return sql`jsonb_build_object('availability', ${availability}, 'state', ${enrichmentWorkState(context, "population", true)})`;
	},
};

const entity: TableBinding<"entity"> = {
	relation: "entity",
	policies: {
		user: {
			type: "owned",
			hideable: true,
			column: "user_id",
			includeGlobal: true,
			plugin: "entity_schema_plugin_id",
		},
		plugin: {
			globalOnly: true,
			type: "discriminator",
			column: "entity_schema_slug",
			ownership: "entitySchemaSlugs",
			ownerColumn: "entity_schema_plugin_id",
		},
	},
	fields: {
		id: column("id"),
		ownership: rowOwnership,
		name: localizedEntityName,
		occursAt: column("occurs_at"),
		restriction: entityRestriction,
		assetStatus: entityAssetStatus,
		createdAt: column("created_at"),
		updatedAt: column("updated_at"),
		externalId: column("external_id"),
		providerId: column("provider_id"),
		populatedAt: column("populated_at"),
		properties: localizedEntityProperties,
		populationStatus: entityPopulationStatus,
		translationStatus: entityTranslationStatus,
		entitySchemaSlug: column("entity_schema_slug"),
		relatedPopulationStatus: entityRelatedPopulationStatus,
		entitySchemaPluginId: column("entity_schema_plugin_id"),
		collectionOrderRevision: column("collection_order_revision"),
		providerCheckedAt: {
			resolve: ({ sqlAlias }) =>
				sql`(select max(request.base_checked_at) from entity_enrichment_request request where request.entity_id = ${sql.raw(`${sqlAlias}.id`)})`,
		},
		providerAssetPreview: {
			resolve: restrictable(
				primaryProviderAssets,
				(context, restriction) =>
					sql`(CASE WHEN ${restriction} IS NULL THEN ${primaryProviderAssets(context)} END)`,
			),
		},
	},
};

// A user's declarations all match that user's events, and repeating the user match in the join makes
// the planner treat it as a filter that leaves one row.
const projectionDeclarations = (userId: null | string) => sql`
	select ${userId === null ? sql`d.user_id, ` : sql``}d.plugin_id, d.entity_schema_slug, d.slug
	from user_event_schema d where d.is_effective and d.projection is not null
	${userId === null ? sql`` : sql`and d.user_id = ${userId}`}`;

/** A fold output's status: failed with its subject's last fold job, pending while one is queued or before the output exists. */
const derivedStatus = (value: string, subject: string) =>
	sql.raw(`case
	when ${subject}.status = 'failed' then 'failed'
	when ${value}.target_id is null or ${subject}.status is distinct from 'ready' then 'pending'
	else 'ready' end`);

const eventSource: CatalogSource = (context) => {
	const value = context.fields.has("projection");
	const status = context.fields.has("projectionStatus");
	if (!value && !status) {
		return { ctes: noCtes, from: context.source };
	}
	const declarations = context.relation("projectionDeclarations");
	return {
		ctes: status ? { projectionDeclarations: projectionDeclarations(context.userId) } : noCtes,
		from: sql`(select e.*
			${value ? sql`, p.value as projection_value` : sql``}
			${status ? sql`, case when d.slug is null then 'none' else ${derivedStatus("p", "f")} end as projection_status` : sql``}
			from ${context.source} e
			left join derived_value p on p.user_id = e.user_id and p.plugin_id = e.event_schema_plugin_id
				and p.kind = 'event' and p.target_id = e.id
			${
				status
					? sql`left join lateral (select f.status from derived_value f
					where f.user_id = e.user_id and f.plugin_id = e.event_schema_plugin_id
						and f.kind = 'subject' and f.target_id in
						(coalesce(p.subject_entity_id, e.entity_id), coalesce(p.subject_entity_id, e.session_entity_id))
					order by f.status = 'failed' desc limit 1) f on true
				left join entity subject on subject.id = e.entity_id
				left join ${declarations} d on ${context.userId === null ? sql`d.user_id = e.user_id and ` : sql``}d.entity_schema_slug = subject.entity_schema_slug
					and coalesce(d.plugin_id, '') = coalesce(e.event_schema_plugin_id, '') and d.slug = e.event_schema_slug`
					: sql``
			}
		)`,
	};
};

const linkedEntityRestriction = (context: CatalogFieldContext) => sql`(
 SELECT schema.restriction FROM entity linked
 JOIN plugin owner ON owner.id=linked.entity_schema_plugin_id
 JOIN definition_entity_schema schema ON schema.plugin_revision_id=owner.active_revision_id AND schema.slug=linked.entity_schema_slug
 WHERE linked.id=${sql.raw(context.sqlAlias)}.entity_id AND schema.restriction IS NOT NULL
 AND linked.properties -> (schema.restriction ->> 'property') = 'true'::jsonb
)`;

const reportField = (name: string, hidden: SqlFragment): FieldBinding => ({
	resolve: (context) => {
		const value = column(name).resolve(context);
		if (!context.restricted) {
			return value;
		}
		const alias = sql.raw(context.sqlAlias);
		return sql`(CASE WHEN ${alias}.subject_kind = 'entity' AND (${alias}.entity_id IS NULL OR ${linkedEntityRestriction(context)} IS NOT NULL) THEN ${hidden} ELSE ${value} END)`;
	},
});

const event: TableBinding<"event"> = {
	relation: "event",
	source: eventSource,
	policies: {
		plugin: { type: "eventDefinition" },
		user: {
			type: "owned",
			column: "user_id",
			includeGlobal: false,
			plugin: "event_schema_plugin_id",
		},
	},
	fields: {
		id: column("id"),
		ownership: rowOwnership,
		revision: column("revision"),
		entityId: column("entity_id"),
		createdAt: column("created_at"),
		updatedAt: column("updated_at"),
		occurredAt: column("occurred_at"),
		projection: column("projection_value"),
		sessionEntityId: column("session_entity_id"),
		eventSchemaSlug: column("event_schema_slug"),
		eventSchemaPluginId: column("event_schema_plugin_id"),
		projectionStatus: {
			resolve: ({ sqlAlias }) => sql`coalesce(${sql.raw(sqlAlias)}.projection_status, 'none')`,
		},
		orderKey: {
			resolve: ({ sqlAlias }) =>
				sql`coalesce(${sql.raw(sqlAlias)}.order_key, ${sql.raw(sqlAlias)}.id)`,
		},
		orderCreatedAt: {
			resolve: ({ sqlAlias }) =>
				sql`coalesce(${sql.raw(sqlAlias)}.order_created_at, ${sql.raw(sqlAlias)}.created_at)`,
		},
		properties: {
			resolve: (context) => {
				const value = column("properties").resolve(context);
				return context.restricted
					? sql`(${value} - ARRAY(SELECT jsonb_array_elements_text(${linkedEntityRestriction(context)} -> 'hiddenEventProperties')))`
					: value;
			},
		},
	},
};

const eventScope: TableBinding<"eventScope"> = {
	relation: "event_scope",
	policies: {
		user: {
			type: "owned",
			column: "user_id",
			includeGlobal: false,
			plugin: "event_schema_plugin_id",
		},
	},
	fields: {
		id: column("id"),
		revision: column("revision"),
		entityId: column("entity_id"),
		eventSchemaPluginId: column("event_schema_plugin_id"),
	},
};

const relationshipProjection: TableBinding<"relationshipProjection"> = {
	relation: "derived_value",
	policies: {
		user: {
			type: "owned",
			column: "user_id",
			plugin: "plugin_id",
			includeGlobal: false,
			where: "kind = 'relationship'",
		},
	},
	fields: {
		value: column("value"),
		sortKey: column("sort_at"),
		filterKey: column("filter_key"),
		relationshipId: column("target_id"),
		subjectEntityId: column("subject_entity_id"),
		relationshipSchemaPluginId: column("plugin_id"),
		relationshipSchemaSlug: column("target_schema_slug"),
	},
};

const rollup: TableBinding<"rollup"> = {
	relation: "derived_rollup",
	policies: {
		user: { type: "owned", column: "user_id", plugin: "plugin_id", includeGlobal: false },
	},
	fields: {
		at: column("at"),
		day: column("day"),
		rollup: column("rollup"),
		rowKey: column("row_key"),
		measure1: column("measure1"),
		measure2: column("measure2"),
		measure3: column("measure3"),
		measure4: column("measure4"),
		measure5: column("measure5"),
		measure6: column("measure6"),
		measure7: column("measure7"),
		measure8: column("measure8"),
		measure9: column("measure9"),
		pluginId: column("plugin_id"),
		measure10: column("measure10"),
		measure11: column("measure11"),
		measure12: column("measure12"),
		measure13: column("measure13"),
		measure14: column("measure14"),
		measure15: column("measure15"),
		measure16: column("measure16"),
		measure17: column("measure17"),
		measure18: column("measure18"),
		measure19: column("measure19"),
		measure20: column("measure20"),
		measure21: column("measure21"),
		measure22: column("measure22"),
		measure23: column("measure23"),
		measure24: column("measure24"),
		measure25: column("measure25"),
		measure26: column("measure26"),
		measure27: column("measure27"),
		measure28: column("measure28"),
		measure29: column("measure29"),
		measure30: column("measure30"),
		measure31: column("measure31"),
		measure32: column("measure32"),
		dimension1: column("dimension1"),
		dimension2: column("dimension2"),
		dimension3: column("dimension3"),
		dimension4: column("dimension4"),
		subjectEntityId: column("subject_entity_id"),
	},
};

const foldBacklogSource: CatalogSource = (context) => ({
	ctes: noCtes,
	from: sql`(select s.user_id, s.plugin_id, s.target_id as entity_id, s.status from ${context.source} s
		union all select r.user_id, r.plugin_id, null, r.status from derived_rebuild r
		where r.user_id = ${context.userId})`,
});

const foldBacklog: TableBinding<"foldBacklog"> = {
	relation: "derived_value",
	source: foldBacklogSource,
	fields: {
		status: column("status"),
		pluginId: column("plugin_id"),
		entityId: column("entity_id"),
	},
	policies: {
		user: {
			type: "owned",
			column: "user_id",
			plugin: "plugin_id",
			includeGlobal: false,
			where: "kind = 'subject' and status <> 'ready'",
		},
	},
};

const relationshipSource: CatalogSource = (context) => {
	if (!context.fields.has("projection")) {
		return { ctes: noCtes, from: context.source };
	}
	const projection = sql.raw(sourceJoinAlias(context.alias));
	const relationship = sql.raw(context.alias);
	return {
		ctes: noCtes,
		from: context.source,
		join: sql`left join derived_value ${projection} on ${projection}.user_id = ${relationship}.user_id
			and ${projection}.plugin_id = ${relationship}.relationship_schema_plugin_id
			and ${projection}.kind = 'relationship' and ${projection}.target_id = ${relationship}.id${
				context.userId === null ? sql`` : sql` and ${projection}.user_id = ${context.userId}`
			}`,
	};
};

const relationship: TableBinding<"relationship"> = {
	relation: "relationship",
	source: relationshipSource,
	policies: {
		admin: { type: "all" },
		user: {
			type: "owned",
			column: "user_id",
			includeGlobal: true,
			plugin: "relationship_schema_plugin_id",
		},
		plugin: {
			globalOnly: false,
			type: "discriminator",
			column: "relationship_schema_slug",
			ownership: "relationshipSchemaSlugs",
			ownerColumn: "relationship_schema_plugin_id",
		},
	},
	fields: {
		id: column("id"),
		key: column("key"),
		ownership: rowOwnership,
		createdAt: column("created_at"),
		properties: column("properties"),
		sourceEntityId: column("source_entity_id"),
		targetEntityId: column("target_entity_id"),
		relationshipSchemaSlug: column("relationship_schema_slug"),
		relationshipSchemaPluginId: column("relationship_schema_plugin_id"),
		collectionRank: { resolve: ({ sqlAlias }) => sql.raw(collectionRankSql(sqlAlias)) },
		projection: {
			joined: "value",
			resolve: ({ sqlAlias }) =>
				sql`(select p.value from derived_value p where p.user_id = ${sql.raw(sqlAlias)}.user_id
				and p.plugin_id = ${sql.raw(sqlAlias)}.relationship_schema_plugin_id
				and p.kind = 'relationship' and p.target_id = ${sql.raw(sqlAlias)}.id)`,
		},
		projectionStatus: {
			resolve: ({ sqlAlias }) => sql`case when exists (select 1 from user_relationship_schema d
					where d.user_id = ${sql.raw(sqlAlias)}.user_id
					and d.plugin_id is not distinct from ${sql.raw(sqlAlias)}.relationship_schema_plugin_id
					and d.slug = ${sql.raw(sqlAlias)}.relationship_schema_slug and d.is_effective and d.projection is not null)
				then (select ${derivedStatus("p", "f")} from (select 1) one
					left join derived_value p on p.user_id = ${sql.raw(sqlAlias)}.user_id
						and p.plugin_id = ${sql.raw(sqlAlias)}.relationship_schema_plugin_id
						and p.kind = 'relationship' and p.target_id = ${sql.raw(sqlAlias)}.id
					left join derived_value f on f.user_id = ${sql.raw(sqlAlias)}.user_id
						and f.plugin_id = ${sql.raw(sqlAlias)}.relationship_schema_plugin_id and f.kind = 'subject'
						and f.target_id = ${sql.raw(sqlAlias)}.source_entity_id)
				else 'none' end`,
		},
	},
};

const plugin: TableBinding<"plugin"> = {
	relation: "plugin",
	policies: {
		admin: { type: "all" },
		user: { plugin: "id", type: "owned", includeGlobal: true, column: "owner_user_id" },
	},
	fields: {
		id: column("id"),
		status: column("status"),
		packageId: column("package_id"),
		name: pluginMessageField("name"),
		activationId: column("activation_id"),
		activeRevisionId: column("active_revision_id"),
		description: pluginMessageField("description"),
		icon: pluginActiveRevisionField("revision.icon"),
		version: pluginActiveRevisionField("revision.version"),
		ingestedAt: pluginActiveRevisionField("revision.created_at"),
		contentHash: pluginActiveRevisionField("revision.content_hash"),
		hasClient: pluginActiveRevisionField("revision.client IS NOT NULL"),
		environmentConfigRevisionId: column("environment_config_revision_id"),
		needsUpdate: { resolve: ({ sqlAlias }) => pluginNeedsUpdate(sqlAlias) },
		configSchema: pluginActiveRevisionField("revision.client_config_schema"),
		userSettingsSchema: pluginActiveRevisionField("revision.user_settings_schema"),
		clientCollectionPages: pluginActiveRevisionField("revision.client -> 'collectionPages'"),
		scope: {
			resolve: ({ sqlAlias }) =>
				sql.raw(`CASE WHEN ${sqlAlias}.owner_user_id IS NULL THEN 'system' ELSE 'user' END`),
		},
	},
};

const pluginInstallation: TableBinding<"pluginInstallation"> = {
	relation: "plugin_installation",
	policies: {
		admin: { type: "all" },
		user: {
			type: "owned",
			column: "user_id",
			plugin: "plugin_id",
			includeGlobal: false,
			where: "uninstalled_at IS NULL",
		},
	},
	fields: {
		id: column("id"),
		health: column("health"),
		pluginId: column("plugin_id"),
		isHidden: column("is_hidden"),
		createdAt: column("created_at"),
		updatedAt: column("updated_at"),
		sortOrder: column("sort_order"),
		config: column("client_config"),
		healthReason: column("health_reason"),
		userSettings: column("user_settings"),
		isInitialized: column("is_initialized"),
		incompatibilityReason: column("incompatibility_reason"),
		activeConfigRevisionId: column("active_config_revision_id"),
		configuredSecrets: textArrayField("configured_secret_paths"),
		conflictingSystemPluginId: {
			resolve: ({ sqlAlias }) =>
				sql.raw(
					`(SELECT system_plugin.id FROM plugin private_plugin JOIN plugin system_plugin ON system_plugin.package_id = private_plugin.package_id AND system_plugin.owner_user_id IS NULL AND system_plugin.status = 'active' WHERE private_plugin.id = ${sqlAlias}.plugin_id AND private_plugin.owner_user_id IS NOT NULL AND ${sqlAlias}.incompatibility_reason = 'package-identity-conflict')`,
				),
		},
	},
};

const pluginPendingActivation: TableBinding<"pluginPendingActivation"> = {
	relation: "plugin_pending_activation",
	policies: { user: { type: "owned", includeGlobal: false, column: "owner_user_id" } },
	fields: {
		id: column("id"),
		source: column("source"),
		review: column("review"),
		pluginId: column("plugin_id"),
		createdAt: column("created_at"),
		reviewRevision: column("review_revision"),
	},
};

const builtRevisionField = (expression: string) =>
	pluginRevisionField("built_revision_id", expression);

const pluginWorkspace: TableBinding<"pluginWorkspace"> = {
	relation: "plugin_draft",
	policies: { user: { type: "owned", includeGlobal: false, column: "owner_user_id" } },
	fields: {
		pluginId: column("plugin_id"),
		updatedAt: column("updated_at"),
		lastBuild: column("last_build"),
		draftRevision: column("draft_revision"),
		previewable: column("built_previewable"),
		icon: builtRevisionField("revision.icon"),
		builtRevisionId: column("built_revision_id"),
		builtDraftRevision: column("built_draft_revision"),
		builtContentHash: builtRevisionField("revision.content_hash"),
		name: {
			resolve: ({ sqlAlias }) =>
				sql.raw(
					`(SELECT jsonb_build_object('namespace', ${sqlAlias}.plugin_id, 'key', revision.name ->> 'key') FROM plugin_revision revision WHERE revision.id = ${sqlAlias}.built_revision_id)`,
				),
		},
		nameCatalogs: builtRevisionField(
			`(SELECT jsonb_object_agg(catalog.locale, jsonb_build_object(revision.name ->> 'key', catalog.catalog -> (revision.name ->> 'key'))) FROM plugin_revision_catalog catalog WHERE catalog.plugin_revision_id = revision.id AND catalog.catalog -> (revision.name ->> 'key') IS NOT NULL)`,
		),
	},
};

const pluginWorkspaceFile: TableBinding<"pluginWorkspaceFile"> = {
	relation: "plugin_draft_file",
	policies: {
		user: {
			column: "plugin_id",
			type: "parentOwned",
			parentColumn: "plugin_id",
			parentTable: "plugin_draft",
			parentOwnerColumn: "owner_user_id",
		},
	},
	fields: {
		path: column("path"),
		isText: column("is_text"),
		pluginId: column("plugin_id"),
		text: {
			resolve: ({ sqlAlias }) =>
				sql.raw(
					`CASE WHEN ${sqlAlias}.is_text THEN convert_from(${sqlAlias}.contents, 'UTF8') END`,
				),
		},
	},
};

const definitionFields = {
	id: column("id"),
	slug: column("slug"),
	name: column("name"),
	pluginId: column("plugin_id"),
	packageId: column("package_id"),
	propertiesSchema: column("properties_schema"),
	pluginRevisionId: column("plugin_revision_id"),
};

const effectiveDefinitionPolicies: { readonly user: CatalogUserPolicy } = {
	user: {
		type: "owned",
		column: "user_id",
		plugin: "plugin_id",
		includeGlobal: false,
		where: "is_effective",
	},
};

const entitySchema: TableBinding<"entitySchema"> = {
	relation: "user_entity_schema",
	policies: {
		...effectiveDefinitionPolicies,
		plugin: { kind: "entity", type: "schemaDefinition" },
	},
	fields: {
		...definitionFields,
		icon: column("icon"),
		editor: column("editor"),
		browse: column("browse"),
		library: column("library"),
		userState: column("user_state"),
		artworkShape: column("artwork_shape"),
		mergeIdentityProperties: textArrayField("merge_identity_properties"),
	},
};

const eventSchema: TableBinding<"eventSchema"> = {
	relation: "user_event_schema",
	fields: { ...definitionFields, entitySchemaSlug: column("entity_schema_slug") },
	policies: { ...effectiveDefinitionPolicies, plugin: { kind: "event", type: "schemaDefinition" } },
};

const relationshipSchema: TableBinding<"relationshipSchema"> = {
	relation: "user_relationship_schema",
	policies: {
		...effectiveDefinitionPolicies,
		plugin: { kind: "relationship", type: "schemaDefinition" },
	},
	fields: {
		...definitionFields,
		userWritePolicy: column("user_write_policy"),
		sourceEntitySchemaSlug: column("source_entity_schema_slug"),
		targetEntitySchemaSlug: column("target_entity_schema_slug"),
	},
};

const signalSchema: TableBinding<"signalSchema"> = {
	relation: "user_signal_schema",
	policies: {
		...effectiveDefinitionPolicies,
		plugin: { kind: "signal", type: "schemaDefinition" },
	},
	fields: {
		...definitionFields,
		catalogState: column("catalog_state"),
		audiencePolicy: column("audience_policy"),
	},
};

const calendarSource: TableBinding<"calendarSource"> = {
	policies: effectiveDefinitionPolicies,
	relation: "user_calendar_source_effective",
	fields: {
		art: column("art"),
		done: column("done"),
		icon: column("icon"),
		name: column("name"),
		slug: column("slug"),
		query: column("query"),
		caption: column("caption"),
		subject: column("subject"),
		startAt: column("start_at"),
		pluginId: column("plugin_id"),
		isHidden: column("is_hidden"),
		precision: column("precision"),
		instantAt: column("instant_at"),
	},
};

const executableDefinitionPolicies: { readonly user: CatalogUserPolicy } = {
	user: { type: "owned", column: "user_id", includeGlobal: false },
};

const executableDefinitionFields = {
	id: column("id"),
	slug: column("slug"),
	name: column("name"),
	pluginId: column("plugin_id"),
	packageId: column("package_id"),
	description: column("description"),
	pluginScope: column("plugin_scope"),
	installationId: column("installation_id"),
};

const pluginConfigEnvironmentSegment = (value: string) =>
	`upper(regexp_replace(regexp_replace(regexp_replace(${value}, '([a-z0-9])([A-Z])', '\\1_\\2', 'g'), '[^a-zA-Z0-9]+', '_', 'g'), '^_+|_+$', '', 'g'))`;

const pluginPackageEnvironmentSegment = (value: string, part: 1 | 2) =>
	`upper(replace(split_part(${value}, '/', ${part}), '-', '_'))`;

const pluginConfigEnvironmentKeySql = (packageId: string, key: string) =>
	`'RYOT_PLUGIN__' || ${pluginPackageEnvironmentSegment(packageId, 1)} || '__' || ${pluginPackageEnvironmentSegment(packageId, 2)} || '__' || ${pluginConfigEnvironmentSegment(key)}`;

const missingPluginConfigKeys = (sqlAlias: string) => `COALESCE((
		SELECT jsonb_agg(CASE WHEN ${sqlAlias}.plugin_scope = 'system' THEN ${pluginConfigEnvironmentKeySql(`${sqlAlias}.package_id`, "required_key.key")} ELSE required_key.key END ORDER BY required_key.position)
		FROM unnest(${sqlAlias}.required_plugin_config_keys) WITH ORDINALITY required_key(key, position)
		WHERE NOT COALESCE(${ingestionReadinessMetadataSql(sqlAlias)}->'availableConfigKeys', '[]'::jsonb) ? required_key.key
	), '[]'::jsonb)`;

const importSource: TableBinding<"importSource"> = {
	relation: "user_import_source",
	policies: executableDefinitionPolicies,
	fields: {
		...executableDefinitionFields,
		plan: column("plan"),
		exportHelp: column("export_help"),
		inputSchema: column("input_schema"),
		workflowSlug: column("workflow_slug"),
		requiredPluginConfigKeys: textArrayField("required_plugin_config_keys"),
		readinessMetadata: {
			resolve: ({ sqlAlias }) => sql.raw(ingestionReadinessMetadataSql(sqlAlias)),
		},
		missingPluginConfigKeys: {
			resolve: ({ sqlAlias }) => sql.raw(missingPluginConfigKeys(sqlAlias)),
		},
		isStartable: {
			resolve: ({ sqlAlias }) =>
				sql.raw(
					`(${sqlAlias}.plugin_id IS NULL OR (${sqlAlias}.workflow_script_id IS NOT NULL AND jsonb_array_length(${missingPluginConfigKeys(sqlAlias)}) = 0))`,
				),
		},
	},
};

const integrationProvider: TableBinding<"integrationProvider"> = {
	relation: "user_integration_provider",
	policies: executableDefinitionPolicies,
	fields: {
		...executableDefinitionFields,
		lot: column("lot"),
		plan: column("plan"),
		browser: column("browser"),
		scriptSlug: column("script_slug"),
		entitlement: column("entitlement"),
		settingsSchema: column("settings_schema"),
		readinessMetadata: {
			resolve: ({ sqlAlias }) => sql.raw(ingestionReadinessMetadataSql(sqlAlias)),
		},
		hasScript: {
			resolve: ({ sqlAlias }) =>
				sql.raw(
					`(${sqlAlias}.plugin_id IS NULL OR ${sqlAlias}.lot = 'push' OR ${sqlAlias}.script_id IS NOT NULL)`,
				),
		},
		readinessConnections: {
			resolve: ({ sqlAlias }) =>
				sql.raw(
					`COALESCE((SELECT jsonb_agg(jsonb_build_object('id', connection.id, 'field', connection.field, 'integrationId', connection.integration_id, 'provider', connection.oauth_provider_slug)) FROM oauth_connection connection WHERE connection.user_id = ${sqlAlias}.user_id AND connection.plugin_installation_id = ${sqlAlias}.installation_id AND connection.integration_provider_slug = ${sqlAlias}.slug AND connection.status = 'connected' AND (connection.expires_at IS NULL OR connection.expires_at > now())), '[]'::jsonb)`,
				),
		},
	},
};

const sandboxProvider: TableBinding<"sandboxProvider"> = {
	relation: "user_sandbox_provider",
	policies: {
		user: { type: "owned", column: "user_id", plugin: "plugin_id", includeGlobal: false },
	},
	fields: {
		id: column("id"),
		slug: column("slug"),
		name: column("name"),
		pluginId: column("plugin_id"),
		packageId: column("package_id"),
		createdAt: column("created_at"),
		updatedAt: column("updated_at"),
		information: column("information"),
		rootEntitySchemaSlug: column("root_entity_schema_slug"),
	},
};

const sandboxProviderOperation: TableBinding<"sandboxProviderOperation"> = {
	relation: "user_sandbox_provider_operation",
	policies: {
		user: { type: "owned", column: "user_id", plugin: "plugin_id", includeGlobal: false },
	},
	fields: {
		pluginId: column("plugin_id"),
		operation: column("operation"),
		packageId: column("package_id"),
		providerId: column("provider_id"),
		optionsSchema: column("options_schema"),
	},
};

const assistantConversation: TableBinding<"assistantConversation"> = {
	relation: "assistant_conversation",
	policies: { user: { type: "owned", column: "user_id", includeGlobal: false } },
	fields: {
		id: column("id"),
		title: column("title"),
		revision: column("revision"),
		createdAt: column("created_at"),
		updatedAt: column("updated_at"),
		status: {
			resolve: ({ sqlAlias }) =>
				sql.raw(`coalesce((select case latest.status
					when 'queued' then 'working'
					when 'running' then 'working'
					when 'awaiting-approval' then 'awaiting-approval'
					when 'awaiting-input' then 'awaiting-input'
					when 'failed' then 'failed'
					else 'idle' end
				from assistant_turn latest
				where latest.conversation_id = ${sqlAlias}.id and latest.user_id = ${sqlAlias}.user_id
				order by latest.created_at desc, latest.id desc limit 1), 'idle')`),
		},
	},
};
const assistantTurn: TableBinding<"assistantTurn"> = {
	relation: "assistant_turn",
	policies: { user: { type: "owned", column: "user_id", includeGlobal: false } },
	fields: {
		id: column("id"),
		text: column("text"),
		round: column("round"),
		status: column("status"),
		failure: column("failure"),
		revision: column("revision"),
		requestId: column("request_id"),
		createdAt: column("created_at"),
		completedAt: column("completed_at"),
		conversationId: column("conversation_id"),
	},
};
const assistantInbox: TableBinding<"assistantInbox"> = {
	relation: "assistant_inbox",
	policies: { user: { type: "owned", column: "user_id", includeGlobal: false } },
	fields: {
		id: column("id"),
		text: column("text"),
		turnId: column("turn_id"),
		capture: column("capture"),
		createdAt: column("created_at"),
		deliveredAt: column("delivered_at"),
		conversationId: column("conversation_id"),
	},
};
const assistantMessage: TableBinding<"assistantMessage"> = {
	relation: "assistant_message",
	policies: { user: { type: "owned", column: "user_id", includeGlobal: false } },
	fields: {
		id: column("id"),
		role: column("role"),
		round: column("round"),
		parts: column("parts"),
		turnId: column("turn_id"),
		sequence: column("sequence"),
		createdAt: column("created_at"),
		conversationId: column("conversation_id"),
	},
};
const assistantToolCall: TableBinding<"assistantToolCall"> = {
	relation: "assistant_tool_call",
	policies: { user: { type: "owned", column: "user_id", includeGlobal: false } },
	fields: {
		id: column("id"),
		call: column("call"),
		round: column("round"),
		result: column("result"),
		turnId: column("turn_id"),
		position: column("position"),
		revision: column("revision"),
		decision: column("decision"),
		createdAt: column("created_at"),
		decidedAt: column("decided_at"),
		completedAt: column("completed_at"),
		conversationId: column("conversation_id"),
	},
};
const assistantUsage: TableBinding<"assistantUsage"> = {
	relation: "assistant_usage",
	policies: { user: { type: "owned", column: "user_id", includeGlobal: false } },
	fields: {
		id: column("id"),
		model: column("model"),
		round: column("round"),
		images: column("images"),
		turnId: column("turn_id"),
		purpose: column("purpose"),
		createdAt: column("created_at"),
		inputTokens: column("input_tokens"),
		outputTokens: column("output_tokens"),
		conversationId: column("conversation_id"),
		reasoningTokens: column("reasoning_tokens"),
		cacheReadTokens: column("cache_read_tokens"),
		promptCharacters: column("prompt_characters"),
		cacheWriteTokens: column("cache_write_tokens"),
	},
};
const savedView: TableBinding<"savedView"> = {
	relation: "user_saved_view_effective",
	policies: {
		user: { type: "owned", column: "user_id", plugin: "plugin_id", includeGlobal: false },
	},
	fields: {
		id: column("id"),
		sort: column("sort"),
		slug: column("slug"),
		name: column("name"),
		icon: column("icon"),
		filter: column("filter"),
		renderer: column("renderer"),
		settings: column("settings"),
		revision: column("revision"),
		pluginId: column("plugin_id"),
		isHidden: column("is_hidden"),
		arguments: column("arguments"),
		packageId: column("package_id"),
		createdAt: column("created_at"),
		updatedAt: column("updated_at"),
		sortOrder: column("sort_order"),
		isBuiltin: column("is_builtin"),
		dataSources: column("data_sources"),
		pluginInstallationId: column("plugin_installation_id"),
		reference: {
			resolve: ({ sqlAlias }) =>
				sql.raw(
					`CASE WHEN ${sqlAlias}.plugin_id IS NULL THEN jsonb_build_object('kind', 'kernel', 'slug', ${sqlAlias}.slug) ELSE jsonb_build_object('kind', 'plugin', 'pluginId', ${sqlAlias}.plugin_id, 'slug', ${sqlAlias}.slug) END`,
				),
		},
	},
};

const notificationChannel: TableBinding<"notificationChannel"> = {
	relation: "notification_channel",
	policies: { user: { type: "owned", column: "user_id", includeGlobal: false } },
	fields: {
		id: column("id"),
		channel: column("platform"),
		createdAt: column("created_at"),
		updatedAt: column("updated_at"),
		isDisabled: column("is_disabled"),
		description: column("description"),
	},
};

const notification: TableBinding<"notification"> = {
	relation: "notification",
	policies: { user: { type: "owned", column: "user_id", includeGlobal: false } },
	fields: {
		id: column("id"),
		state: column("state"),
		reason: column("reason"),
		outcome: column("outcome"),
		settledAt: column("settled_at"),
		createdAt: column("created_at"),
		reminderId: {
			resolve: ({ sqlAlias }) =>
				sql.raw(
					`(select r.id from reminder r where r.notification_id = ${sqlAlias}.id and r.user_id = ${sqlAlias}.user_id and r.removed_at is null)`,
				),
		},
	},
};

const notificationDelivery: TableBinding<"notificationDelivery"> = {
	relation: "notification_delivery",
	policies: {
		user: {
			parentColumn: "id",
			type: "parentOwned",
			column: "notification_id",
			parentTable: "notification",
			parentOwnerColumn: "user_id",
		},
	},
	fields: {
		id: column("id"),
		reason: column("reason"),
		status: column("status"),
		channel: column("channel"),
		claimedAt: column("claimed_at"),
		settledAt: column("settled_at"),
		channelId: column("channel_id"),
		description: column("description"),
		notificationId: column("notification_id"),
	},
};

const reminder: TableBinding<"reminder"> = {
	relation: "reminder",
	policies: { user: { type: "owned", column: "user_id", includeGlobal: false } },
	fields: {
		id: column("id"),
		state: column("state"),
		dueAt: column("due_at"),
		reason: column("reason"),
		message: column("message"),
		outcome: column("outcome"),
		timezone: column("timezone"),
		revision: column("revision"),
		entityId: column("entity_id"),
		settledAt: column("settled_at"),
		removedAt: column("removed_at"),
		createdAt: column("created_at"),
		updatedAt: column("updated_at"),
		entityTitle: column("entity_title"),
		processingAt: column("processing_at"),
		replacementId: column("replacement_id"),
		parentEntityId: column("parent_entity_id"),
		originalSchedule: column("original_schedule"),
	},
};

const notificationSubscription: TableBinding<"notificationSubscription"> = {
	relation: "notification_subscription",
	policies: {
		admin: { type: "all" },
		user: {
			type: "owned",
			column: "user_id",
			includeGlobal: false,
			plugin: "signal_schema_plugin_id",
		},
	},
	fields: {
		id: column("id"),
		userId: column("user_id"),
		isActive: column("is_active"),
		createdAt: column("created_at"),
		updatedAt: column("updated_at"),
		signalSchemaSlug: column("signal_schema_slug"),
		signalSchemaPluginId: column("signal_schema_plugin_id"),
	},
};

const integration: TableBinding<"integration"> = {
	relation: "integration",
	policies: {
		user: {
			type: "owned",
			column: "user_id",
			includeGlobal: false,
			plugin: installationPlugin("integration"),
		},
	},
	fields: {
		id: column("id"),
		lot: column("lot"),
		name: column("name"),
		provider: column("provider"),
		createdAt: column("created_at"),
		updatedAt: column("updated_at"),
		packageId: installationPackageId,
		isDisabled: column("is_disabled"),
		webhookToken: column("webhook_token"),
		extraSettings: column("extra_settings"),
		excludedSites: column("excluded_sites"),
		lastFinishedAt: column("last_finished_at"),
		minimumProgress: column("minimum_progress"),
		maximumProgress: column("maximum_progress"),
		providerSpecifics: column("client_provider_specifics"),
		pluginId: {
			resolve: ({ sqlAlias }) =>
				sql.raw(
					`(SELECT installation.plugin_id FROM plugin_installation installation WHERE installation.id = ${sqlAlias}.plugin_installation_id AND installation.user_id = ${sqlAlias}.user_id)`,
				),
		},
	},
};

const importRun: TableBinding<"importRun"> = {
	relation: "import_run",
	policies: {
		user: {
			type: "owned",
			column: "user_id",
			includeGlobal: false,
			plugin: installationPlugin("import_run"),
		},
	},
	fields: {
		id: column("id"),
		source: column("source"),
		status: column("status"),
		startedAt: column("started_at"),
		createdAt: column("created_at"),
		updatedAt: column("updated_at"),
		finishedAt: column("finished_at"),
		expiryReason: column("expiry_reason"),
		blockReasons: column("block_reasons"),
		inputSummary: column("input_summary"),
		blockDeadline: column("block_deadline"),
		failureReason: column("failure_reason"),
		integrationId: column("integration_id"),
		pluginInstallationId: column("plugin_installation_id"),
		summary: { resolve: ({ sqlAlias }) => ingestionSummarySql(sqlAlias) },
		activities: { resolve: ({ sqlAlias }) => ingestionActivitiesSql(sqlAlias) },
	},
};

const importIssue: TableBinding<"importIssue"> = {
	relation: "import_issue",
	fields: { id: column("id"), data: column("data"), runId: column("run_id") },
	policies: {
		user: {
			column: "run_id",
			parentColumn: "id",
			type: "parentOwned",
			parentTable: "import_run",
			parentOwnerColumn: "user_id",
			plugin: `(SELECT ${installationPlugin("run")} FROM import_run run WHERE run.id = import_issue.run_id)`,
		},
	},
};

const accountProviderExists = (sqlAlias: string, providerId: string) =>
	`EXISTS (SELECT 1 FROM account WHERE account.user_id = ${sqlAlias}.id AND account.provider_id = '${providerId}')`;

const user: TableBinding<"user"> = {
	relation: "user",
	policies: { admin: { type: "all" }, user: { type: "self", column: "id" } },
	fields: {
		id: column("id"),
		name: column("name"),
		image: column("image"),
		email: column("email"),
		createdAt: column("created_at"),
		disabledAt: column("disabled_at"),
		preferences: column("preferences"),
		pluginPublisher: column("plugin_publisher"),
		twoFactorEnabled: column("two_factor_enabled"),
		pluginCatalogVersion: {
			resolve: ({ sqlAlias }) => pluginCatalogVersion(sql.raw(`${sqlAlias}.id`)),
		},
		passkeyCount: {
			resolve: ({ sqlAlias }) =>
				sql.raw(`(SELECT count(*)::int FROM passkey WHERE passkey.user_id = ${sqlAlias}.id)`),
		},
		twoFactorStatus: {
			resolve: ({ sqlAlias }) =>
				sql.raw(`jsonb_build_object(
				'enabled', COALESCE(${sqlAlias}.two_factor_enabled, false),
				'available', ${accountProviderExists(sqlAlias, "credential")}
			)`),
		},
		canChangePluginPublisher: {
			resolve: ({ sqlAlias }) =>
				sql.raw(
					`NOT EXISTS (SELECT 1 FROM plugin WHERE plugin.owner_user_id = ${sqlAlias}.id AND plugin.status <> 'inactive' AND split_part(plugin.package_id, '/', 1) = ${sqlAlias}.plugin_publisher)`,
				),
		},
		authState: {
			resolve: ({ sqlAlias }) => {
				const credential = accountProviderExists(sqlAlias, "credential");
				const oidc = accountProviderExists(sqlAlias, "oidc");
				return sql.raw(`CASE
					WHEN ${credential} AND ${oidc} THEN 'mixed'
					WHEN ${credential} THEN 'credential'
					WHEN ${oidc} THEN 'oidc'
					ELSE 'none'
				END`);
			},
		},
	},
};

const apiKey: TableBinding<"apiKey"> = {
	relation: "apikey",
	policies: { user: { type: "owned", includeGlobal: false, column: "reference_id" } },
	fields: {
		id: column("id"),
		name: column("name"),
		start: column("start"),
		createdAt: column("created_at"),
		expiresAt: column("expires_at"),
		lastUsedAt: column("last_request"),
		scopes: {
			resolve: ({ sqlAlias }) =>
				sql`COALESCE((${sql.raw(sqlAlias)}.permissions::jsonb) -> ${API_KEY_SCOPES_PERMISSION}, '[]'::jsonb)`,
		},
	},
};

const connectedApp: TableBinding<"connectedApp"> = {
	relation: "oauth_consent",
	policies: { user: { type: "owned", column: "user_id", includeGlobal: false } },
	fields: {
		id: column("id"),
		createdAt: column("created_at"),
		scopes: textArrayField("scopes"),
		name: {
			resolve: ({ sqlAlias }) =>
				sql.raw(
					`(SELECT COALESCE(client.name, client.client_id) FROM oauth_client client WHERE client.client_id = ${sqlAlias}.client_id)`,
				),
		},
		lastUsedAt: {
			resolve: ({ sqlAlias }) =>
				sql.raw(
					// Signed access tokens are not stored, so renewing one is what leaves a trace.
					`(SELECT max(token.created_at) FROM oauth_refresh_token token WHERE token.user_id = ${sqlAlias}.user_id AND token.client_id = ${sqlAlias}.client_id)`,
				),
		},
	},
};

const oauthConnection: TableBinding<"oauthConnection"> = {
	relation: "oauth_connection",
	policies: { user: { type: "owned", column: "user_id", includeGlobal: false } },
	fields: {
		id: column("id"),
		status: {
			resolve: ({ sqlAlias }) =>
				sql.raw(`CASE
				WHEN ${sqlAlias}.status <> 'failed'
					AND ${sqlAlias}.expires_at <= statement_timestamp() THEN 'expired'
				ELSE ${sqlAlias}.status
			END`),
		},
	},
};

const backupRun: TableBinding<"backupRun"> = {
	relation: "backup_run",
	policies: { user: { type: "owned", column: "user_id", includeGlobal: false } },
	fields: {
		id: column("id"),
		kind: column("kind"),
		status: column("status"),
		failure: column("failure"),
		progress: column("progress"),
		startedAt: column("started_at"),
		expiresAt: column("expires_at"),
		createdAt: column("created_at"),
		finishedAt: column("finished_at"),
		artifactProvider: column("artifact_provider"),
	},
};

const entityProviderAsset: TableBinding<"entityProviderAsset"> = {
	relation: "entity_provider_asset",
	fields: {
		asset: column("asset"),
		purpose: column("purpose"),
		position: column("position"),
		entityId: column("entity_id"),
		sourceId: column("source_id"),
	},
	policies: {
		plugin: { where: "published", column: "entity_id", type: "parentEntity" },
		user: {
			parentColumn: "id",
			where: "published",
			type: "parentOwned",
			column: "entity_id",
			includeGlobal: true,
			parentTable: "entity",
			restrictedParent: true,
			parentOwnerColumn: "user_id",
			plugin:
				"(SELECT owner.entity_schema_plugin_id FROM entity owner WHERE owner.id = entity_provider_asset.entity_id)",
		},
	},
};

const entityTranslation: TableBinding<"entityTranslation"> = {
	relation: "entity_translation",
	policies: { admin: { type: "all" } },
	fields: {
		name: column("name"),
		language: column("language"),
		entityId: column("entity_id"),
		createdAt: column("created_at"),
		updatedAt: column("updated_at"),
		properties: column("properties"),
		populatedAt: column("populated_at"),
	},
};

const sandboxScript: TableBinding<"sandboxScript"> = {
	relation: "sandbox_script",
	policies: { admin: { type: "all" } },
	fields: {
		id: column("id"),
		slug: column("slug"),
		name: column("name"),
		metadata: column("metadata"),
		createdAt: column("created_at"),
		providerId: column("provider_id"),
		contentHash: column("content_hash"),
		compiledFormat: column("compiled_format"),
		pluginRevisionId: column("plugin_revision_id"),
	},
};

const userLifecycleOperation: TableBinding<"userLifecycleOperation"> = {
	relation: "user_lifecycle_operation",
	policies: { admin: { type: "all" } },
	fields: {
		id: column("id"),
		kind: column("kind"),
		status: column("status"),
		userId: column("user_id"),
		failure: column("failure"),
		startedAt: column("started_at"),
		createdAt: column("created_at"),
		finishedAt: column("finished_at"),
		resetResult: column("reset_result"),
	},
};

const migrationReportDetail: TableBinding<"migrationReportDetail"> = {
	relation: "migration_report_detail",
	policies: { admin: { type: "all" } },
	fields: {
		seq: column("seq"),
		detail: column("detail"),
		createdAt: column("created_at"),
		reportSeq: column("report_seq"),
	},
};

const migrationReportTotalDetails: FieldBinding = {
	resolve: ({ sqlAlias }) =>
		sql.raw(`CASE WHEN ${sqlAlias}.code IS NULL THEN NULL ELSE COALESCE(${sqlAlias}.count, 0) END`),
};

const contentReport: TableBinding<"contentReport"> = {
	relation: "content_report",
	policies: { admin: { type: "all" } },
	fields: {
		id: column("id"),
		reason: column("reason"),
		status: column("status"),
		entityId: column("entity_id"),
		pluginId: column("plugin_id"),
		createdAt: column("created_at"),
		reporterId: column("reporter_id"),
		resolvedAt: column("resolved_at"),
		subjectKind: column("subject_kind"),
		subjectDetail: column("subject_detail"),
		details: reportField("details", sql`NULL`),
		subjectName: reportField("subject_name", sql`''`),
	},
};

const hiddenEntity: TableBinding<"hiddenEntity"> = {
	relation: "hidden_entity",
	policies: { user: { type: "self", column: "user_id" } },
	fields: {
		id: column("id"),
		entityId: column("entity_id"),
		createdAt: column("created_at"),
		entityName: {
			resolve: (context) =>
				context.restricted
					? sql`(CASE WHEN ${linkedEntityRestriction(context)} IS NOT NULL THEN '' ELSE ${sql.raw(context.sqlAlias)}.entity_name END)`
					: column("entity_name").resolve(context),
		},
	},
};

const migrationReport: TableBinding<"migrationReport"> = {
	relation: "migration_report",
	policies: { admin: { type: "all" } },
	fields: {
		seq: column("seq"),
		code: column("code"),
		count: column("count"),
		level: column("level"),
		phase: column("phase"),
		message: column("message"),
		createdAt: column("created_at"),
		totalDetails: migrationReportTotalDetails,
		elapsedSeconds: column("elapsed_seconds"),
	},
};

const bindings: { readonly [Name in CatalogTableName]: TableBinding<Name> } = {
	user,
	event,
	apiKey,
	entity,
	plugin,
	rollup,
	reminder,
	backupRun,
	importRun,
	savedView,
	eventScope,
	foldBacklog,
	eventSchema,
	integration,
	importIssue,
	hiddenEntity,
	connectedApp,
	entitySchema,
	importSource,
	relationship,
	signalSchema,
	notification,
	contentReport,
	sandboxScript,
	assistantTurn,
	calendarSource,
	assistantInbox,
	assistantUsage,
	oauthConnection,
	migrationReport,
	sandboxProvider,
	pluginWorkspace,
	assistantMessage,
	entityTranslation,
	assistantToolCall,
	pluginInstallation,
	relationshipSchema,
	entityProviderAsset,
	integrationProvider,
	notificationChannel,
	pluginWorkspaceFile,
	notificationDelivery,
	assistantConversation,
	migrationReportDetail,
	relationshipProjection,
	userLifecycleOperation,
	pluginPendingActivation,
	sandboxProviderOperation,
	notificationSubscription,
};

const tables = new Map(
	Object.entries(bindings).map(([name, binding]) => {
		const logical = getCatalogTable(name);
		if (!logical) {
			throw new Error(`Catalog table '${name}' has no logical declaration`);
		}
		return [name, bindTable(logical, binding)] as const;
	}),
);

export const physicalJsonElementsTable = bindTable(jsonElementsTable, {
	policies: {},
	relation: "jsonElements",
	fields: {
		ordinal: column("ordinal"),
		value: {
			resolve: ({ sqlAlias }) =>
				sql`NULLIF(${sql.raw(sqlAlias)}.${sql.identifier("value")}, 'null'::jsonb)`,
		},
	},
});

export const physicalCatalogTable = (name: string): undefined | PhysicalCatalogTable => {
	const table = tables.get(name);
	if (table !== undefined || !name.startsWith(SOURCE_ENTITY_TABLE_PREFIX)) {
		return table;
	}
	return bindTable(sourceEntityTable, {
		relation: name,
		policies: { user: { type: "public" } },
		fields: { rank: column("rank"), entityId: column("entity_id") },
	});
};
