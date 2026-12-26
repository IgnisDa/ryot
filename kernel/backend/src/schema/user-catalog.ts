import type { Filter } from "@ryot-io/contract/modules/filters/schemas";
import type { SourcePlan } from "@ryot-io/contract/modules/plugins/execution";
import type { PluginImportSource } from "@ryot-io/contract/modules/plugins/manifest/import-sources";
import type {
	PluginBrowserSource,
	PluginIntegrationProvider,
} from "@ryot-io/contract/modules/plugins/manifest/integrations";
import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import type { SavedViewRenderer } from "@ryot-io/contract/modules/saved-views/schemas";
import type { ProviderInformation } from "@ryot-io/contract/modules/scripts/schemas";
import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { Entitlement } from "@ryot-io/contract/schema/entitlement";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import type { DisplayText, Message } from "@ryot-io/i18n/message";
import { boolean, integer, jsonb, snakeCase, text } from "drizzle-orm/pg-core";

import type { StoredExportHelp } from "./tables/definitions";
import { timestamptz } from "./tables/timestamps";

type PluginScope = "user" | "system";

const executableColumns = () => ({
	pluginId: text(),
	id: text().notNull(),
	slug: text().notNull(),
	installationId: text(),
	configRevisionId: text(),
	pluginRevisionId: text(),
	userId: text().notNull(),
	position: integer().notNull(),
	name: jsonb().$type<Message>().notNull(),
	pluginScope: text().$type<PluginScope>(),
	packageId: text().$type<PluginPackageId>(),
	description: jsonb().$type<Message>().notNull(),
});

// Views over the persisted catalog, created at boot by `userCatalogStatements`, not by migrations.
export const userImportSource = snakeCase
	.view("user_import_source", {
		...executableColumns(),
		workflowScriptId: text(),
		workflowSlug: text().notNull(),
		exportHelp: jsonb().$type<StoredExportHelp>(),
		requiredPluginConfigKeys: text().array().notNull(),
		inputSchema: jsonb().$type<PropertySchema>().notNull(),
		plan: jsonb().$type<NonNullable<PluginImportSource["plan"]>>(),
	})
	.existing();

export const userIntegrationProvider = snakeCase
	.view("user_integration_provider", {
		...executableColumns(),
		scriptId: text(),
		scriptSlug: text(),
		plan: jsonb().$type<SourcePlan>(),
		entitlement: text().$type<Entitlement>(),
		browser: jsonb().$type<PluginBrowserSource>(),
		settingsSchema: jsonb().$type<PropertySchema>().notNull(),
		lot: text().$type<PluginIntegrationProvider["lot"]>().notNull(),
	})
	.existing();

export const userSavedViewEffective = snakeCase
	.view("user_saved_view_effective", {
		sort: text(),
		pluginId: text(),
		id: text().notNull(),
		slug: text().notNull(),
		icon: text().notNull(),
		createdAt: timestamptz(),
		updatedAt: timestamptz(),
		userId: text().notNull(),
		defaultSortOrder: integer(),
		pluginInstallationId: text(),
		revision: integer().notNull(),
		isHidden: boolean().notNull(),
		sortOrder: integer().notNull(),
		isBuiltin: boolean().notNull(),
		filter: jsonb().$type<Filter>(),
		packageId: text().$type<PluginPackageId>(),
		dataSources: jsonb().$type<RyotQLDocument>(),
		name: jsonb().$type<DisplayText>().notNull(),
		renderer: jsonb().$type<SavedViewRenderer>().notNull(),
		settings: jsonb().$type<Readonly<Record<string, JsonValue>>>().notNull(),
		arguments: jsonb().$type<Readonly<Record<string, JsonValue>>>().notNull(),
	})
	.existing();

export const userSandboxProvider = snakeCase
	.view("user_sandbox_provider", {
		id: text().notNull(),
		slug: text().notNull(),
		userId: text().notNull(),
		pluginId: text().notNull(),
		installationId: text().notNull(),
		createdAt: timestamptz().notNull(),
		updatedAt: timestamptz().notNull(),
		rootEntitySchemaSlug: text().notNull(),
		name: jsonb().$type<Message>().notNull(),
		pluginScope: text().$type<PluginScope>().notNull(),
		packageId: text().$type<PluginPackageId>().notNull(),
		information: jsonb().$type<ProviderInformation>().notNull(),
	})
	.existing();
