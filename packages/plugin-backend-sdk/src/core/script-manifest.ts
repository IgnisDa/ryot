import {
	AutomationAfterInputProjection,
	AutomationPolicyInputProjection,
} from "@ryot-app/contract/modules/automations/lifecycle";
import type { AuthoredAppSchema } from "@ryot-app/contract/modules/plugins/manifest-text";
import {
	PluginProviderOperation,
	ProviderEntityInputs,
	ProviderRelatedInputs,
} from "@ryot-app/contract/modules/plugins/provider-inputs";
import { JsonValue } from "@ryot-app/contract/schema/json";
import { strictStruct } from "@ryot-app/contract/schema/utils";
import { Schema } from "@ryot-app/plugin-kit/effect";

import { nonEmptyString } from "./primitives";

const appSchema = Schema.declare<AuthoredAppSchema>((_value): _value is AuthoredAppSchema => true);
const manifestStringSchema = Schema.String.pipe(
	Schema.check(Schema.makeFilter((value) => value.length > 0 && value === value.trim())),
);
const manifestSlugSchema = Schema.String.pipe(
	Schema.check(Schema.makeFilter((value) => /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(value))),
);
const sandboxManifestBaseFields = { slug: manifestSlugSchema, name: manifestStringSchema };
export const sandboxManifestSchema = Schema.Union([
	strictStruct({ ...sandboxManifestBaseFields, kind: Schema.Literal("operation") }),
	strictStruct({ ...sandboxManifestBaseFields, kind: Schema.Literal("workflow") }),
	strictStruct({
		...sandboxManifestBaseFields,
		kind: Schema.Literal("automation"),
		automationType: Schema.Literal("automation"),
		inputProjection: AutomationAfterInputProjection,
	}),
	strictStruct({
		...sandboxManifestBaseFields,
		kind: Schema.Literal("automation"),
		automationType: Schema.Literal("policy"),
		inputProjection: AutomationPolicyInputProjection,
	}),
	strictStruct({
		...sandboxManifestBaseFields,
		kind: Schema.Literal("provider"),
		searchOptionsSchema: Schema.optional(appSchema),
		assetInputs: Schema.optional(ProviderEntityInputs),
		relatedInputs: Schema.optional(ProviderRelatedInputs),
		translationInputs: Schema.optional(ProviderEntityInputs),
		providerOperations: Schema.Array(PluginProviderOperation),
	}),
	strictStruct({ ...sandboxManifestBaseFields, kind: Schema.Literal("fold") }),
	strictStruct({ ...sandboxManifestBaseFields, kind: Schema.Literal("assistant-program") }),
]);
export type SandboxManifest = Schema.Schema.Type<typeof sandboxManifestSchema>;
export const executionMetadataSchema = strictStruct({
	metadata: JsonValue,
	sandboxScriptId: nonEmptyString,
	startedAt: Schema.optional(nonEmptyString),
});
export type ExecutionMetadata = Schema.Schema.Type<typeof executionMetadataSchema>;
