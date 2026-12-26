import type { ProviderLibraryMembership } from "@ryot-io/contract/modules/entity-providers/schemas";
import type { EntitySchemaBrowse } from "@ryot-io/contract/modules/filters/browse";
import type { Filter } from "@ryot-io/contract/modules/filters/schemas";
import type { PluginEventGroup } from "@ryot-io/contract/modules/plugins/event-groups";
import type { SourcePlan } from "@ryot-io/contract/modules/plugins/execution";
import type {
	EntityArtworkShape,
	EntityEditorDeclaration,
	EntityRestriction,
	PluginEntityUserStatePolicy,
	PluginRelationshipRetention,
	PluginRelationshipUserWritePolicy,
} from "@ryot-io/contract/modules/plugins/manifest/entity-schemas";
import type { EventHistory } from "@ryot-io/contract/modules/plugins/manifest/event-history";
import type { PluginImportSource } from "@ryot-io/contract/modules/plugins/manifest/import-sources";
import type {
	PluginBrowserSource,
	PluginIntegrationProvider,
} from "@ryot-io/contract/modules/plugins/manifest/integrations";
import type {
	PluginSignalAudiencePolicy,
	PluginSignalSchedule,
	PluginSignalSchema,
} from "@ryot-io/contract/modules/plugins/manifest/signals";
import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import type {
	CountText,
	RowSourcePrecision,
	RowSourceQuery,
	RowText,
} from "@ryot-io/contract/modules/ryotql/row-source";
import type {
	SavedViewRenderer,
	SavedViewSubject,
} from "@ryot-io/contract/modules/saved-views/schemas";
import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { Entitlement } from "@ryot-io/contract/schema/entitlement";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import type {
	DefinitionProjection,
	DefinitionRelationshipProjection,
} from "@ryot-io/definitions/snapshot";
import type { Message } from "@ryot-io/i18n/message";
import { generateId } from "better-auth";
import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	foreignKey,
	index,
	integer,
	jsonb,
	primaryKey,
	snakeCase,
	text,
	unique,
} from "drizzle-orm/pg-core";

import { user } from "./auth";
import { plugin, pluginInstallation, pluginRevision } from "./core";

export type StoredExportHelp = { readonly steps?: ReadonlyArray<Message> } & Omit<
	NonNullable<PluginImportSource["exportHelp"]>,
	"steps"
>;

type SavedViewSettings = Readonly<Record<string, JsonValue>>;

const definitionColumns = () => ({
	slug: text().notNull(),
	position: integer().notNull(),
	name: jsonb().$type<Message>().notNull(),
	id: text()
		.primaryKey()
		.$defaultFn(() => /* @__PURE__ */ generateId()),
});

export const definitionEntitySchema = snakeCase.table(
	"definition_entity_schema",
	{
		...definitionColumns(),
		icon: text().notNull(),
		refreshIntervalDays: integer(),
		occursAtProperties: text().array(),
		browse: jsonb().$type<EntitySchemaBrowse>(),
		restriction: jsonb().$type<EntityRestriction>(),
		editor: jsonb().$type<EntityEditorDeclaration>(),
		artworkShape: text().$type<EntityArtworkShape>(),
		mergeIdentityProperties: text().array().notNull(),
		library: jsonb().$type<ProviderLibraryMembership>(),
		userState: jsonb().$type<PluginEntityUserStatePolicy>(),
		propertiesSchema: jsonb().$type<PropertySchema>().notNull(),
		pluginRevisionId: text().references(() => pluginRevision.id, { onDelete: "cascade" }),
	},
	(table) => [
		unique("definition_entity_schema_revision_slug_unique")
			.on(table.pluginRevisionId, table.slug)
			.nullsNotDistinct(),
		index("definition_entity_schema_slug_idx").on(table.slug),
	],
);

export const definitionEventSchema = snakeCase.table(
	"definition_event_schema",
	{
		...definitionColumns(),
		history: jsonb().$type<EventHistory>(),
		eventGroup: jsonb().$type<PluginEventGroup>(),
		projection: jsonb().$type<DefinitionProjection>(),
		propertiesSchema: jsonb().$type<PropertySchema>().notNull(),
		entitySchemaId: text()
			.notNull()
			.references(() => definitionEntitySchema.id, { onDelete: "cascade" }),
	},
	(table) => [
		unique("definition_event_schema_entity_slug_unique").on(table.entitySchemaId, table.slug),
	],
);

export const definitionRelationshipSchema = snakeCase.table(
	"definition_relationship_schema",
	{
		keyed: boolean().notNull().default(false),
		...definitionColumns(),
		sourceEntitySchemaSlug: text(),
		targetEntitySchemaSlug: text(),
		retention: text().$type<PluginRelationshipRetention>(),
		propertiesSchema: jsonb().$type<PropertySchema>().notNull(),
		projection: jsonb().$type<DefinitionRelationshipProjection>(),
		userWritePolicy: text().$type<PluginRelationshipUserWritePolicy>(),
		pluginRevisionId: text().references(() => pluginRevision.id, { onDelete: "cascade" }),
	},
	(table) => [
		unique("definition_relationship_schema_revision_slug_unique")
			.on(table.pluginRevisionId, table.slug)
			.nullsNotDistinct(),
		index("definition_relationship_schema_slug_idx").on(table.slug),
	],
);

export const definitionSignalSchema = snakeCase.table(
	"definition_signal_schema",
	{
		...definitionColumns(),
		notificationHookSlug: text().notNull(),
		propertiesSchema: jsonb().$type<PropertySchema>().notNull(),
		audiencePolicy: jsonb().$type<PluginSignalAudiencePolicy>().notNull(),
		catalogState: text().$type<PluginSignalSchema["catalogState"]>().notNull(),
		pluginRevisionId: text().references(() => pluginRevision.id, { onDelete: "cascade" }),
	},
	(table) => [
		unique("definition_signal_schema_revision_slug_unique")
			.on(table.pluginRevisionId, table.slug)
			.nullsNotDistinct(),
		index("definition_signal_schema_slug_idx").on(table.slug),
	],
);

export const definitionSavedView = snakeCase.table(
	"definition_saved_view",
	{
		...definitionColumns(),
		sort: text(),
		icon: text().notNull(),
		sortOrder: integer().notNull(),
		filter: jsonb().$type<Filter>(),
		dataSources: jsonb().$type<RyotQLDocument>(),
		settings: jsonb().$type<SavedViewSettings>().notNull(),
		renderer: jsonb().$type<SavedViewRenderer>().notNull(),
		arguments: jsonb().$type<Readonly<Record<string, JsonValue>>>().notNull().default({}),
		pluginRevisionId: text().references(() => pluginRevision.id, { onDelete: "cascade" }),
	},
	(table) => [
		unique("definition_saved_view_revision_slug_unique")
			.on(table.pluginRevisionId, table.slug)
			.nullsNotDistinct(),
		index("definition_saved_view_slug_idx").on(table.slug),
	],
);

export const definitionCalendarSource = snakeCase.table(
	"definition_calendar_source",
	{
		...definitionColumns(),
		art: text(),
		done: text(),
		opens: text(),
		instantAt: text(),
		icon: text().notNull(),
		startAt: text().notNull(),
		caption: jsonb().$type<RowText>(),
		together: jsonb().$type<CountText>(),
		query: jsonb().$type<RowSourceQuery>().notNull(),
		subject: jsonb().$type<SavedViewSubject>().notNull(),
		precision: text().$type<RowSourcePrecision>().notNull(),
		pluginRevisionId: text()
			.notNull()
			.references(() => pluginRevision.id, { onDelete: "cascade" }),
	},
	(table) => [
		unique("definition_calendar_source_revision_slug_unique").on(
			table.pluginRevisionId,
			table.slug,
		),
		index("definition_calendar_source_slug_idx").on(table.slug),
	],
);

export const definitionSignalSchedule = snakeCase.table(
	"definition_signal_schedule",
	{
		instantAt: text(),
		delayDays: integer(),
		slug: text().notNull(),
		dueAt: text().notNull(),
		signal: text().notNull(),
		occurrence: text().notNull(),
		position: integer().notNull(),
		readSchemaSlugs: text().array(),
		entitlement: text().$type<Entitlement>(),
		query: jsonb().$type<RowSourceQuery>().notNull(),
		subject: jsonb().$type<SavedViewSubject>().notNull(),
		precision: text().$type<RowSourcePrecision>().notNull(),
		properties: jsonb().$type<PluginSignalSchedule["properties"]>().notNull(),
		freshness: jsonb().$type<NonNullable<PluginSignalSchedule["freshness"]>>(),
		id: text()
			.primaryKey()
			.$defaultFn(() => /* @__PURE__ */ generateId()),
		pluginRevisionId: text()
			.notNull()
			.references(() => pluginRevision.id, { onDelete: "cascade" }),
	},
	(table) => [
		unique("definition_signal_schedule_revision_slug_unique").on(
			table.pluginRevisionId,
			table.slug,
		),
	],
);

export const definitionImportSource = snakeCase.table(
	"definition_import_source",
	{
		...definitionColumns(),
		workflowScriptSlug: text(),
		workflowSlug: text().notNull(),
		exportHelp: jsonb().$type<StoredExportHelp>(),
		description: jsonb().$type<Message>().notNull(),
		requiredPluginConfigKeys: text().array().notNull(),
		inputSchema: jsonb().$type<PropertySchema>().notNull(),
		plan: jsonb().$type<NonNullable<PluginImportSource["plan"]>>(),
		pluginRevisionId: text()
			.notNull()
			.references(() => pluginRevision.id, { onDelete: "cascade" }),
	},
	(table) => [
		unique("definition_import_source_revision_slug_unique").on(table.pluginRevisionId, table.slug),
		index("definition_import_source_slug_idx").on(table.slug),
	],
);

export const definitionIntegrationProvider = snakeCase.table(
	"definition_integration_provider",
	{
		...definitionColumns(),
		scriptSlug: text(),
		plan: jsonb().$type<SourcePlan>(),
		entitlement: text().$type<Entitlement>(),
		browser: jsonb().$type<PluginBrowserSource>(),
		description: jsonb().$type<Message>().notNull(),
		settingsSchema: jsonb().$type<PropertySchema>().notNull(),
		lot: text().$type<PluginIntegrationProvider["lot"]>().notNull(),
		pluginRevisionId: text()
			.notNull()
			.references(() => pluginRevision.id, { onDelete: "cascade" }),
	},
	(table) => [
		check(
			"definition_integration_provider_script_check",
			sql`(${table.lot} = 'push') = (${table.scriptSlug} is null)`,
		),
		check(
			"definition_integration_provider_browser_check",
			sql`(${table.lot} = 'browser') = (${table.browser} is not null)`,
		),
		unique("definition_integration_provider_revision_slug_unique").on(
			table.pluginRevisionId,
			table.slug,
		),
		index("definition_integration_provider_slug_idx").on(table.slug),
	],
);

export const definitionProvider = snakeCase.table(
	"definition_provider",
	{
		slug: text().notNull(),
		position: integer().notNull(),
		rootEntitySchemaSlug: text().notNull(),
		pluginRevisionId: text()
			.notNull()
			.references(() => pluginRevision.id, { onDelete: "cascade" }),
	},
	(table) => [primaryKey({ columns: [table.pluginRevisionId, table.slug] })],
);

export const definitionProviderOperation = snakeCase.table(
	"definition_provider_operation",
	{
		operation: text().notNull(),
		scriptSlug: text().notNull(),
		providerSlug: text().notNull(),
		pluginRevisionId: text().notNull(),
		optionsSchema: jsonb().$type<PropertySchema>(),
	},
	(table) => [
		primaryKey({ columns: [table.pluginRevisionId, table.providerSlug, table.operation] }),
		foreignKey({
			name: "definition_provider_operation_provider_fk",
			columns: [table.pluginRevisionId, table.providerSlug],
			foreignColumns: [definitionProvider.pluginRevisionId, definitionProvider.slug],
		}).onDelete("cascade"),
	],
);

/** Each user's resolved installations, maintained from their inputs by triggers; never written directly. */
export const userPlugin = snakeCase.table(
	"user_plugin",
	{
		ownerUserId: text(),
		configRevisionId: text(),
		isHidden: boolean().notNull(),
		isListed: boolean().notNull(),
		sortOrder: integer().notNull(),
		isExecutable: boolean().notNull(),
		installationId: text().primaryKey(),
		isDefinitionEffective: boolean().notNull(),
		scope: text().$type<"user" | "system">().notNull(),
		packageId: text().$type<PluginPackageId>().notNull(),
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		health: text().$type<(typeof pluginInstallation.$inferSelect)["health"]>().notNull(),
		pluginId: text()
			.notNull()
			.references(() => plugin.id, { onDelete: "cascade" }),
		activeRevisionId: text()
			.notNull()
			.references(() => pluginRevision.id, { onDelete: "cascade" }),
	},
	(table) => [
		foreignKey({
			name: "user_plugin_installation_fk",
			columns: [table.installationId, table.userId],
			foreignColumns: [pluginInstallation.id, pluginInstallation.userId],
		}).onDelete("cascade"),
		unique("user_plugin_user_id_plugin_id_unique").on(table.userId, table.pluginId),
		index("user_plugin_plugin_id_idx").on(table.pluginId),
		index("user_plugin_active_revision_id_idx").on(table.activeRevisionId),
	],
);
