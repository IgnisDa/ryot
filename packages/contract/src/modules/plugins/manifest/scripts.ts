import { Schema } from "effect";

import { Entitlement } from "../../../schema/entitlement";
import { JsonValue } from "../../../schema/json";
import { strictStruct } from "../../../schema/utils";
import {
	AutomationAfterInputProjection,
	AutomationPolicyInputProjection,
} from "../../automations/lifecycle";
import { POLICY_SAFE_SANDBOX_CAPABILITIES } from "../../scripts/wire";
import { SandboxExecutionMetadata } from "../execution-metadata";
import { ManifestText } from "../manifest-text";
import {
	PluginProviderOperation,
	ProviderEntityInputs,
	ProviderRelatedInputs,
} from "../provider-inputs";
import { PluginHttpOrigins } from "./http";
import { pluginManifestSlug, sandboxManifestString } from "./primitives";
import { PluginPropertySchema } from "./property-schemas";

const PluginScriptFields = {
	...SandboxExecutionMetadata.fields,
	entry: Schema.String,
	slug: pluginManifestSlug,
	name: sandboxManifestString,
};

export const PluginProviderInformation = strictStruct({
	source: sandboxManifestString,
	canonicalLanguage: Schema.optional(sandboxManifestString),
});

export type PluginProviderInformation = Schema.Schema.Type<typeof PluginProviderInformation>;

export const PluginProvider = strictStruct({
	name: ManifestText,
	slug: pluginManifestSlug,
	rootEntitySchemaSlug: Schema.String,
	information: PluginProviderInformation,
});

export type PluginProvider = Schema.Schema.Type<typeof PluginProvider>;

const providerOperationsDeclare = (
	script: { readonly providerOperations: ReadonlyArray<PluginProviderOperation> } & Partial<
		Record<"assetInputs" | "relatedInputs" | "translationInputs" | "searchOptionsSchema", unknown>
	>,
) => {
	const declares = (operation: PluginProviderOperation) =>
		script.providerOperations.includes(operation);
	return (
		(new Set(script.providerOperations).size === script.providerOperations.length &&
			declares("details") &&
			declares("assets") === (script.assetInputs !== undefined) &&
			declares("translate") === (script.translationInputs !== undefined) &&
			(declares("related") || script.relatedInputs === undefined) &&
			(declares("search") || script.searchOptionsSchema === undefined)) ||
		"A provider declares details and unique operations; asset and translation inputs exactly with their operation, related inputs and search options only with theirs"
	);
};

export const PluginScript = Schema.Union([
	strictStruct({
		...PluginScriptFields,
		kind: Schema.Literal("operation"),
		providerSlug: Schema.optional(pluginManifestSlug),
	}),
	strictStruct({ ...PluginScriptFields, kind: Schema.Literal("fold") }),
	strictStruct({ ...PluginScriptFields, kind: Schema.Literal("page-recognition") }),
	strictStruct({
		...PluginScriptFields,
		kind: Schema.Literal("query"),
		capabilities: Schema.Array(Schema.Literals([...POLICY_SAFE_SANDBOX_CAPABILITIES])),
	}),
	strictStruct({
		...PluginScriptFields,
		capabilities: Schema.Tuple([]),
		kind: Schema.Literal("workflow"),
	}),
	strictStruct({
		...PluginScriptFields,
		kind: Schema.Literal("automation"),
		automationType: Schema.Literal("automation"),
		inputProjection: AutomationAfterInputProjection,
	}),
	strictStruct({
		...PluginScriptFields,
		kind: Schema.Literal("automation"),
		automationType: Schema.Literal("policy"),
		inputProjection: AutomationPolicyInputProjection,
		capabilities: Schema.Array(Schema.Literals([...POLICY_SAFE_SANDBOX_CAPABILITIES])),
	}),
	strictStruct({
		...PluginScriptFields,
		kind: Schema.Literal("provider"),
		/** Origins only this provider's runs call, besides the plugin's `httpOrigins`. */
		httpOrigins: Schema.optional(PluginHttpOrigins),
		assetInputs: Schema.optional(ProviderEntityInputs),
		relatedInputs: Schema.optional(ProviderRelatedInputs),
		translationInputs: Schema.optional(ProviderEntityInputs),
		providerOperations: Schema.Array(PluginProviderOperation),
		searchOptionsSchema: Schema.optional(PluginPropertySchema),
	}).pipe(Schema.check(Schema.makeFilter(providerOperationsDeclare))),
]);

export type PluginScript = Schema.Schema.Type<typeof PluginScript>;

const PluginCronFields = {
	slug: pluginManifestSlug,
	description: sandboxManifestString,
	schedule: Schema.Union([
		strictStruct({ cron: sandboxManifestString }),
		strictStruct({ tier: Schema.Literal("infrequent") }),
	]),
};

export const PluginCron = strictStruct({ ...PluginCronFields, scriptSlug: pluginManifestSlug });

export type PluginCron = Schema.Schema.Type<typeof PluginCron>;

export const PluginUserBootstrapEntity = strictStruct({
	name: sandboxManifestString,
	entitySchemaSlug: pluginManifestSlug,
	properties: Schema.Record(Schema.String, JsonValue),
});

export type PluginUserBootstrapEntity = Schema.Schema.Type<typeof PluginUserBootstrapEntity>;

export const PluginUserBootstrap = Schema.Union([
	strictStruct({
		slug: pluginManifestSlug,
		scriptSlug: pluginManifestSlug,
		description: sandboxManifestString,
	}),
	strictStruct({
		slug: pluginManifestSlug,
		description: sandboxManifestString,
		entities: Schema.Array(PluginUserBootstrapEntity).pipe(Schema.check(Schema.isMinLength(1))),
	}),
]);

type PluginUserBootstrap = Schema.Schema.Type<typeof PluginUserBootstrap>;

export const PluginOperationJsonSchema = Schema.Record(Schema.String, JsonValue);

export type PluginOperationJsonSchema = Schema.Schema.Type<typeof PluginOperationJsonSchema>;

export const PluginOperationHints = strictStruct({
	idempotent: Schema.Boolean,
	destructive: Schema.Boolean,
});

export type PluginOperationHints = Schema.Schema.Type<typeof PluginOperationHints>;

/** What an operation definition declares to be callable by clients and the assistant. */
export const PluginOperationPublic = strictStruct({
	hints: PluginOperationHints,
	title: sandboxManifestString,
	description: sandboxManifestString,
	entitlement: Schema.optional(Entitlement),
	demoAccess: Schema.Literals(["allowed", "protected"]),
	numericAction: Schema.optional(
		strictStruct({ title: ManifestText, query: pluginManifestSlug, rows: Schema.NonEmptyString }),
	),
});

export type PluginOperationPublic = Schema.Schema.Type<typeof PluginOperationPublic>;

export const PluginOperation = strictStruct({
	...PluginOperationPublic.fields,
	slug: pluginManifestSlug,
	scriptSlug: pluginManifestSlug,
	input: PluginOperationJsonSchema,
	output: PluginOperationJsonSchema,
});

export type PluginOperation = Schema.Schema.Type<typeof PluginOperation>;

export const PluginWorkflow = strictStruct({
	slug: pluginManifestSlug,
	scriptSlug: pluginManifestSlug,
});

export type PluginWorkflow = Schema.Schema.Type<typeof PluginWorkflow>;
