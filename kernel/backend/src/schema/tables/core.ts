import type { PluginActivationSource } from "@ryot-io/contract/modules/plugins/authority";
import type { PluginCaptureLayout } from "@ryot-io/contract/modules/plugins/drafts";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type {
	AuthoredPropertySchema,
	ManifestText,
} from "@ryot-io/contract/modules/plugins/manifest-text";
import type {
	PluginActivationReview,
	PluginDiagnostic,
	PluginInstallationIncompatibilityReason,
} from "@ryot-io/contract/modules/plugins/schemas";
import type {
	ProviderInformation,
	SandboxScriptMetadata,
} from "@ryot-io/contract/modules/scripts/schemas";
import { PLUGIN_PACKAGE_ID_PATTERN, type PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { CompiledCatalog } from "@ryot-io/i18n/catalog";
import type { Message } from "@ryot-io/i18n/message";
import { generateId } from "better-auth";
import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	bytea,
	check,
	foreignKey,
	index,
	integer,
	jsonb,
	type PgTableExtraConfigValue,
	primaryKey,
	smallint,
	snakeCase,
	text,
	unique,
	uniqueIndex,
} from "drizzle-orm/pg-core";

import type { PluginSandboxAuthority } from "#modules/scripts/authorization/plugin-authority";

import { user } from "./auth";
import { clientArtifact } from "./client-artifacts";
import { timestamptz, updatedAtColumn } from "./timestamps";

export const pluginConfigEncryptionKey = snakeCase.table(
	"plugin_config_encryption_key",
	{
		id: text().notNull(),
		key: bytea().notNull(),
		singleton: boolean().primaryKey().default(true),
		createdAt: timestamptz().defaultNow().notNull(),
	},
	(table) => [
		check("plugin_config_encryption_key_singleton_check", sql`${table.singleton} = true`),
		check("plugin_config_encryption_key_length_check", sql`octet_length(${table.key}) = 32`),
	],
);

export const systemDefinitionValidation = snakeCase.table(
	"system_definition_validation",
	{ fingerprint: text().notNull(), singleton: boolean().primaryKey().default(true) },
	(table) => [
		check("system_definition_validation_singleton_check", sql`${table.singleton} = true`),
	],
);

export const plugin = snakeCase.table(
	"plugin",
	{
		builtRelease: text(),
		status: text().notNull(),
		activeRevisionId: text(),
		rebuildFailedRelease: text(),
		environmentConfigRevisionId: text(),
		createdAt: timestamptz().defaultNow().notNull(),
		packageId: text().$type<PluginPackageId>().notNull(),
		ownerId: text("owner_user_id").references(() => user.id, { onDelete: "cascade" }),
		activationId: text()
			.notNull()
			.$defaultFn(() => /* @__PURE__ */ generateId()),
		id: text()
			.notNull()
			.primaryKey()
			.$defaultFn(() => /* @__PURE__ */ generateId()),
	},
	(table) => [
		check(
			"plugin_package_id_format_check",
			sql`${table.packageId} ~ ${sql.raw(`'${PLUGIN_PACKAGE_ID_PATTERN}'`)}`,
		),
		unique("plugin_id_package_unique").on(table.id, table.packageId),
		check(
			"plugin_active_revision_check",
			sql`${table.status} <> 'active' or ${table.activeRevisionId} is not null`,
		),
		foreignKey({
			name: "plugin_active_revision_owner_fk",
			columns: [table.activeRevisionId, table.id],
			foreignColumns: [pluginRevision.id, pluginRevision.pluginId],
		}),
		foreignKey({
			name: "plugin_environment_config_revision_fk",
			columns: [table.environmentConfigRevisionId, table.activeRevisionId],
			foreignColumns: [pluginConfigRevision.id, pluginConfigRevision.pluginRevisionId],
		}),
		check(
			"plugin_environment_config_scope_check",
			sql`${table.ownerId} is null or ${table.environmentConfigRevisionId} is null`,
		),
		index("plugin_owner_id_idx").on(table.ownerId),
		uniqueIndex("plugin_owner_package_id_unique").on(
			table.packageId,
			sql`(case when ${table.ownerId} is null then '0' else '1' || ${table.ownerId} end)`,
		),
	],
);

export const pluginSource = snakeCase.table("plugin_source", {
	hash: text().notNull().primaryKey(),
});

export const pluginSourceFile = snakeCase.table(
	"plugin_source_file",
	{
		path: text().notNull(),
		contents: bytea().notNull(),
		sourceHash: text()
			.notNull()
			.references(() => pluginSource.hash),
	},
	(table) => [primaryKey({ columns: [table.sourceHash, table.path] })],
);

export const pluginRevision = snakeCase.table(
	"plugin_revision",
	{
		icon: text(),
		version: text().notNull(),
		agentInstructions: text(),
		activatedAt: timestamptz(),
		clientArtifactHash: text(),
		pluginId: text().notNull(),
		contentHash: text().notNull(),
		name: jsonb().$type<ManifestText>(),
		description: jsonb().$type<ManifestText>(),
		createdAt: timestamptz().defaultNow().notNull(),
		client: jsonb().$type<PluginManifest["client"]>(),
		manifest: jsonb().$type<PluginManifest>().notNull(),
		queries: jsonb().$type<PluginManifest["queries"]>(),
		packageId: text().$type<PluginPackageId>().notNull(),
		hooks: jsonb().$type<PluginManifest["hooks"]>().notNull(),
		folds: jsonb().$type<PluginManifest["folds"]>().notNull(),
		crons: jsonb().$type<PluginManifest["crons"]>().notNull(),
		memberships: jsonb().$type<PluginManifest["memberships"]>(),
		dependencies: jsonb().$type<PluginManifest["dependencies"]>(),
		scripts: jsonb().$type<PluginManifest["scripts"]>().notNull(),
		id: text()
			.primaryKey()
			.$defaultFn(() => generateId()),
		startingPoints: jsonb().$type<PluginManifest["startingPoints"]>(),
		workflows: jsonb().$type<PluginManifest["workflows"]>().notNull(),
		providers: jsonb().$type<PluginManifest["providers"]>().notNull(),
		oauthProviders: jsonb().$type<PluginManifest["oauthProviders"]>(),
		sandboxAuthority: jsonb().$type<PluginSandboxAuthority>().notNull(),
		operations: jsonb().$type<PluginManifest["operations"]>().notNull(),
		clientConfigSchema: jsonb().$type<AuthoredPropertySchema>().notNull(),
		configSchema: jsonb().$type<PluginManifest["configSchema"]>().notNull(),
		sourceHash: text()
			.notNull()
			.references(() => pluginSource.hash),
		signalSchemas: jsonb().$type<PluginManifest["signalSchemas"]>().notNull(),
		entitySchemas: jsonb().$type<PluginManifest["entitySchemas"]>().notNull(),
		userBootstrap: jsonb().$type<PluginManifest["userBootstrap"]>().notNull(),
		userSettingsSchema: jsonb().$type<PluginManifest["userSettingsSchema"]>(),
		httpRateLimits: jsonb().$type<PluginManifest["httpRateLimits"]>().notNull(),
		relationshipSchemas: jsonb().$type<PluginManifest["relationshipSchemas"]>().notNull(),
		integrationProviders: jsonb().$type<PluginManifest["integrationProviders"]>().notNull(),
	},
	(table): PgTableExtraConfigValue[] => [
		check(
			"plugin_revision_manifest_sections_check",
			sql`${table.name} is not distinct from (${table.manifest} -> 'metadata' -> 'name') and ${table.icon} is not distinct from (${table.manifest} -> 'metadata' ->> 'icon') and ${table.description} is not distinct from (${table.manifest} -> 'metadata' -> 'description') and ${table.version} is not distinct from (${table.manifest} -> 'metadata' ->> 'version') and ${table.packageId} is not distinct from (${table.manifest} -> 'metadata' ->> 'packageId') and ${table.client} is not distinct from (${table.manifest} -> 'client') and ${table.agentInstructions} is not distinct from (${table.manifest} ->> 'agentInstructions') and ${table.hooks} is not distinct from (${table.manifest} -> 'hooks') and ${table.folds} is not distinct from (${table.manifest} -> 'folds') and ${table.crons} is not distinct from (${table.manifest} -> 'crons') and ${table.scripts} is not distinct from (${table.manifest} -> 'scripts') and ${table.workflows} is not distinct from (${table.manifest} -> 'workflows') and ${table.providers} is not distinct from (${table.manifest} -> 'providers') and ${table.oauthProviders} is not distinct from (${table.manifest} -> 'oauthProviders') and ${table.operations} is not distinct from (${table.manifest} -> 'operations') and ${table.configSchema} is not distinct from (${table.manifest} -> 'configSchema') and ${table.signalSchemas} is not distinct from (${table.manifest} -> 'signalSchemas') and ${table.entitySchemas} is not distinct from (${table.manifest} -> 'entitySchemas') and ${table.userBootstrap} is not distinct from (${table.manifest} -> 'userBootstrap') and ${table.memberships} is not distinct from (${table.manifest} -> 'memberships') and ${table.userSettingsSchema} is not distinct from (${table.manifest} -> 'userSettingsSchema') and ${table.httpRateLimits} is not distinct from (${table.manifest} -> 'httpRateLimits') and ${table.relationshipSchemas} is not distinct from (${table.manifest} -> 'relationshipSchemas') and ${table.integrationProviders} is not distinct from (${table.manifest} -> 'integrationProviders')`,
		),
		unique("plugin_revision_plugin_content_unique").on(table.pluginId, table.contentHash),
		unique("plugin_revision_id_plugin_unique").on(table.id, table.pluginId),
		foreignKey({
			name: "plugin_revision_owner_package_fk",
			columns: [table.pluginId, table.packageId],
			foreignColumns: [plugin.id, plugin.packageId],
		})
			.onDelete("cascade")
			.onUpdate("restrict"),
		foreignKey({
			name: "plugin_revision_client_artifact_package_fk",
			columns: [table.clientArtifactHash, table.packageId],
			foreignColumns: [clientArtifact.hash, clientArtifact.packageId],
		}),
	],
);

export const pluginRevisionCatalog = snakeCase.table(
	"plugin_revision_catalog",
	{
		locale: text().notNull(),
		catalog: jsonb().$type<CompiledCatalog>().notNull(),
		pluginRevisionId: text()
			.notNull()
			.references(() => pluginRevision.id, { onDelete: "cascade" }),
	},
	(table) => [primaryKey({ columns: [table.pluginRevisionId, table.locale] })],
);

export const pluginPendingActivation = snakeCase.table(
	"plugin_pending_activation",
	{
		baseRevisionId: text(),
		revisionId: text().notNull(),
		reviewRevision: integer().notNull().default(0),
		createdAt: timestamptz().defaultNow().notNull(),
		source: text().$type<PluginActivationSource>().notNull(),
		review: jsonb().$type<PluginActivationReview>().notNull(),
		ownerUserId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		id: text()
			.notNull()
			.primaryKey()
			.$defaultFn(() => /* @__PURE__ */ generateId()),
		pluginId: text()
			.notNull()
			.unique()
			.references(() => plugin.id, { onDelete: "cascade" }),
	},
	(table) => [
		check(
			"plugin_pending_activation_source_check",
			sql`${table.source} in ('push', 'install', 'update', 'rebuild', 'draft')`,
		),
		index("plugin_pending_activation_owner_user_id_idx").on(table.ownerUserId),
		foreignKey({
			columns: [table.revisionId, table.pluginId],
			name: "plugin_pending_activation_revision_fk",
			foreignColumns: [pluginRevision.id, pluginRevision.pluginId],
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.baseRevisionId, table.pluginId],
			name: "plugin_pending_activation_base_revision_fk",
			foreignColumns: [pluginRevision.id, pluginRevision.pluginId],
		}).onDelete("cascade"),
	],
);

export type PluginDraftOrigin = "user" | "assistant";

export type PluginDraftTrialKind = "query" | "operation";

type PluginDraftBuild = {
	readonly draftRevision: number;
	readonly status: "built" | "failed";
	readonly diagnostics: ReadonlyArray<PluginDiagnostic>;
};

export const pluginDraft = snakeCase.table(
	"plugin_draft",
	{
		builtRevisionId: text(),
		updatedAt: updatedAtColumn(),
		builtDraftRevision: integer(),
		untriedDraftRevision: integer(),
		draftSourceHash: text().notNull(),
		lastBuild: jsonb().$type<PluginDraftBuild>(),
		draftRevision: integer().notNull().default(1),
		createdAt: timestamptz().defaultNow().notNull(),
		origin: text().$type<PluginDraftOrigin>().notNull(),
		builtPreviewable: boolean().notNull().default(false),
		ownerUserId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		pluginId: text()
			.primaryKey()
			.references(() => plugin.id, { onDelete: "cascade" }),
	},
	(table) => [
		check("plugin_draft_origin_check", sql`${table.origin} in ('user', 'assistant')`),
		check(
			"plugin_draft_built_check",
			sql`(${table.builtRevisionId} is null) = (${table.builtDraftRevision} is null) and ${table.builtDraftRevision} <= ${table.draftRevision}`,
		),
		index("plugin_draft_owner_user_id_idx").on(table.ownerUserId),
		index("plugin_draft_built_revision_id_idx").on(table.builtRevisionId),
		foreignKey({
			name: "plugin_draft_built_revision_fk",
			columns: [table.builtRevisionId, table.pluginId],
			foreignColumns: [pluginRevision.id, pluginRevision.pluginId],
		}),
	],
);

export const pluginDraftFile = snakeCase.table(
	"plugin_draft_file",
	{
		path: text().notNull(),
		isText: boolean().notNull(),
		contents: bytea().notNull(),
		pluginId: text()
			.notNull()
			.references(() => pluginDraft.pluginId, { onDelete: "cascade" }),
	},
	(table) => [primaryKey({ columns: [table.pluginId, table.path] })],
);

export const pluginDraftTrial = snakeCase.table(
	"plugin_draft_trial",
	{
		name: text().notNull(),
		signature: text().notNull(),
		kind: text().$type<PluginDraftTrialKind>().notNull(),
		pluginId: text()
			.notNull()
			.references(() => pluginDraft.pluginId, { onDelete: "cascade" }),
	},
	(table) => [
		check("plugin_draft_trial_kind_check", sql`${table.kind} in ('operation', 'query')`),
		primaryKey({ columns: [table.pluginId, table.kind, table.name, table.signature] }),
	],
);

export const pluginDraftCapture = snakeCase.table(
	"plugin_draft_capture",
	{
		width: integer().notNull(),
		height: integer().notNull(),
		contents: bytea().notNull(),
		revisionId: text().notNull(),
		draftRevision: integer().notNull(),
		createdAt: timestamptz().defaultNow().notNull(),
		layout: text().$type<PluginCaptureLayout>().notNull(),
		id: text()
			.notNull()
			.unique()
			.$defaultFn(() => generateId()),
		pluginId: text()
			.notNull()
			.references(() => pluginDraft.pluginId, { onDelete: "cascade" }),
	},
	(table) => [
		check("plugin_draft_capture_layout_check", sql`${table.layout} in ('phone', 'full')`),
		primaryKey({ columns: [table.pluginId, table.layout] }),
	],
);

export const pluginInstallation = snakeCase.table(
	"plugin_installation",
	{
		healthReason: text(),
		uninstalledAt: timestamptz(),
		updatedAt: updatedAtColumn(),
		sortOrder: integer().notNull().default(0),
		isHidden: boolean().notNull().default(false),
		dataAllowed: boolean().notNull().default(false),
		createdAt: timestamptz().defaultNow().notNull(),
		isInitialized: boolean().notNull().default(false),
		ingestionRetiring: boolean().notNull().default(false),
		configuredSecretPaths: text().array().notNull().default([]),
		incompatibilityReason: text().$type<PluginInstallationIncompatibilityReason>(),
		clientConfig: jsonb().$type<Record<string, JsonValue>>().notNull().default({}),
		userSettings: jsonb().$type<Record<string, JsonValue>>().notNull().default({}),
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		activeConfigRevisionId: text().references((): AnyPgColumn => pluginConfigRevision.id),
		pluginId: text()
			.notNull()
			.references(() => plugin.id, { onDelete: "cascade" }),
		id: text()
			.notNull()
			.primaryKey()
			.$defaultFn(() => /* @__PURE__ */ generateId()),
		health: text()
			.$type<"ready" | "failed" | "installing" | "incompatible" | "needs-configuration">()
			.notNull()
			.default("ready"),
	},
	(table) => [
		check(
			"plugin_installation_incompatibility_reason_check",
			sql`${table.incompatibilityReason} is null or (${table.incompatibilityReason} in ('package-identity-conflict', 'rebuild-required', 'ryot-upgrade-required') and ${table.health} = 'incompatible')`,
		),
		index("plugin_installation_user_id_idx").on(table.userId),
		index("plugin_installation_plugin_id_idx").on(table.pluginId),
		unique("plugin_installation_user_plugin_unique").on(table.userId, table.pluginId),
		unique("plugin_installation_id_user_id_unique").on(table.id, table.userId),
	],
);

export const pluginConfigRevision = snakeCase.table(
	"plugin_config_revision",
	{
		nonce: bytea().notNull(),
		encryptedPayload: bytea(),
		payloadPrunedAt: timestamptz(),
		encryptionKeyId: text().notNull(),
		payloadFingerprint: text().notNull(),
		configuredKeys: text().array().notNull(),
		createdAt: timestamptz().defaultNow().notNull(),
		id: text()
			.primaryKey()
			.$defaultFn(() => generateId()),
		ownerUserId: text().references(() => user.id, { onDelete: "cascade" }),
		pluginRevisionId: text()
			.notNull()
			.references(() => pluginRevision.id, { onDelete: "cascade" }),
		pluginInstallationId: text().references((): AnyPgColumn => pluginInstallation.id, {
			onDelete: "set null",
		}),
	},
	(table) => [
		index("plugin_config_revision_installation_idx").on(table.pluginInstallationId),
		unique("plugin_config_revision_id_revision_unique").on(table.id, table.pluginRevisionId),
		index("plugin_config_revision_owner_idx").on(table.ownerUserId),
		index("plugin_config_revision_package_idx").on(table.pluginRevisionId),
		check(
			"plugin_config_revision_scope_check",
			sql`${table.ownerUserId} is not null or ${table.pluginInstallationId} is null`,
		),
		check(
			"plugin_config_revision_payload_check",
			sql`(${table.encryptedPayload} is null) = (${table.payloadPrunedAt} is not null)`,
		),
		check(
			"plugin_config_revision_envelope_check",
			sql`octet_length(${table.nonce}) = 12 and (${table.encryptedPayload} is null or octet_length(${table.encryptedPayload}) >= 16)`,
		),
	],
);

export const sandboxProvider = snakeCase.table(
	"sandbox_provider",
	{
		slug: text().notNull(),
		updatedAt: updatedAtColumn(),
		rootEntitySchemaSlug: text().notNull(),
		name: jsonb().$type<Message>().notNull(),
		createdAt: timestamptz().defaultNow().notNull(),
		information: jsonb().$type<ProviderInformation>().notNull(),
		pluginId: text()
			.notNull()
			.references(() => plugin.id, { onDelete: "cascade" }),
		id: text()
			.notNull()
			.primaryKey()
			.$defaultFn(() => /* @__PURE__ */ generateId()),
	},
	(table) => [
		index("sandbox_provider_plugin_id_idx").on(table.pluginId),
		index("sandbox_provider_root_entity_schema_slug_idx").on(table.rootEntitySchemaSlug),
		unique("sandbox_provider_plugin_id_unique").on(table.pluginId, table.slug),
	],
);

export const sandboxScript = snakeCase.table(
	"sandbox_script",
	{
		source: text(),
		slug: text().notNull(),
		name: text().notNull(),
		contentHash: text().notNull(),
		compiledCode: text().notNull(),
		compiledFormat: smallint().notNull().default(1),
		createdAt: timestamptz().defaultNow().notNull(),
		metadata: jsonb().$type<SandboxScriptMetadata>().notNull(),
		providerId: text().references(() => sandboxProvider.id, { onDelete: "cascade" }),
		pluginRevisionId: text().references(() => pluginRevision.id, { onDelete: "cascade" }),
		id: text()
			.notNull()
			.primaryKey()
			.$defaultFn(() => /* @__PURE__ */ generateId()),
	},
	(table) => [
		check(
			"sandbox_script_source_owner_check",
			sql`(${table.pluginRevisionId} is null) = (${table.source} is not null)`,
		),
		index("sandbox_script_provider_id_idx").on(table.providerId),
		unique("sandbox_script_id_revision_unique").on(table.id, table.pluginRevisionId),
		index("sandbox_script_plugin_revision_id_idx").on(table.pluginRevisionId),
		unique("sandbox_script_revision_slug_unique").on(table.pluginRevisionId, table.slug),
		uniqueIndex("sandbox_script_kernel_slug_content_hash_unique")
			.on(table.slug, table.contentHash)
			.where(sql`${table.pluginRevisionId} is null`),
	],
);

export const kernelScript = snakeCase.table("kernel_script", {
	slug: text().primaryKey(),
	scriptId: text()
		.notNull()
		.unique()
		.references(() => sandboxScript.id, { onDelete: "restrict" }),
});

export const sandboxWorkflowReference = snakeCase.table(
	"sandbox_workflow_reference",
	{
		executionId: text().primaryKey(),
		pluginInstallationId: text().references(() => pluginInstallation.id, { onDelete: "restrict" }),
		scriptId: text()
			.notNull()
			.references(() => sandboxScript.id, { onDelete: "cascade" }),
	},
	(table) => [
		index("sandbox_workflow_reference_script_id_idx").on(table.scriptId),
		index("sandbox_workflow_reference_plugin_installation_id_idx").on(table.pluginInstallationId),
	],
);
