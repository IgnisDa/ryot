import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import {
	PluginNetworkAccess,
	pluginNetworkAccess,
} from "@ryot-io/contract/modules/plugins/manifest/network-access";
import { providerOperationScriptSlug } from "@ryot-io/contract/modules/plugins/provider-inputs";
import { SandboxScriptKind } from "@ryot-io/contract/modules/scripts/schemas";
import { Schema } from "effect";

import { PluginSchemaScope, ScriptPluginRevision } from "./principal";

export const PluginSandboxAuthority = Schema.Struct({
	network: PluginNetworkAccess,
	schemaScope: PluginSchemaScope,
	packageId: ScriptPluginRevision.fields.packageId,
	configSchema: ScriptPluginRevision.fields.configSchema,
	scriptKinds: Schema.Record(Schema.String, SandboxScriptKind),
	workflowScripts: ScriptPluginRevision.fields.workflowScripts,
	userBootstrapScriptSlugs: ScriptPluginRevision.fields.userBootstrapScriptSlugs,
});

export type PluginSandboxAuthority = Schema.Schema.Type<typeof PluginSandboxAuthority>;

export const pluginSandboxAuthority = (manifest: PluginManifest): PluginSandboxAuthority => ({
	configSchema: manifest.configSchema,
	network: pluginNetworkAccess(manifest),
	packageId: manifest.metadata.packageId,
	workflowScripts: Object.fromEntries(
		manifest.workflows.map(({ slug, scriptSlug }) => [slug, scriptSlug]),
	),
	userBootstrapScriptSlugs: manifest.userBootstrap.flatMap((entry) =>
		"scriptSlug" in entry ? [entry.scriptSlug] : [],
	),
	scriptKinds: Object.fromEntries(
		manifest.scripts.flatMap(
			(script): ReadonlyArray<readonly [string, typeof SandboxScriptKind.Type]> =>
				script.kind === "provider"
					? script.providerOperations.map((operation) => [
							providerOperationScriptSlug(script.slug, operation),
							script.kind,
						])
					: [[script.slug, script.kind]],
		),
	),
	schemaScope: {
		signalSchemaSlugs: manifest.signalSchemas.map(({ slug }) => slug),
		entitySchemaSlugs: manifest.entitySchemas.map(({ slug }) => slug),
		relationshipSchemaSlugs: manifest.relationshipSchemas.map(({ slug }) => slug),
		eventSchemas: manifest.entitySchemas.flatMap((entity) =>
			entity.eventSchemas.map((event) => ({
				eventSchemaSlug: event.slug,
				entitySchemaSlug: entity.slug,
			})),
		),
	},
});
