import {
	AutomationAfterInputProjection,
	AutomationPolicyInputProjection,
} from "@ryot-io/contract/modules/automations/lifecycle";
import type { AuthoredPropertySchema } from "@ryot-io/contract/modules/plugins/manifest-text";
import {
	PluginProviderOperation,
	ProviderEntityInputs,
	ProviderRelatedInputs,
} from "@ryot-io/contract/modules/plugins/provider-inputs";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { strictStruct } from "@ryot-io/contract/schema/utils";
import { Schema } from "@ryot-io/plugin-kit/effect";

import { nonEmptyString } from "./primitives";

const propertySchema = Schema.declare<AuthoredPropertySchema>(
	(_value): _value is AuthoredPropertySchema => true,
);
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
		assetInputs: Schema.optional(ProviderEntityInputs),
		searchOptionsSchema: Schema.optional(propertySchema),
		relatedInputs: Schema.optional(ProviderRelatedInputs),
		translationInputs: Schema.optional(ProviderEntityInputs),
		httpOrigins: Schema.optional(Schema.Array(Schema.String)),
		providerOperations: Schema.Array(PluginProviderOperation),
	}),
	strictStruct({ ...sandboxManifestBaseFields, kind: Schema.Literal("fold") }),
	strictStruct({ ...sandboxManifestBaseFields, kind: Schema.Literal("query") }),
	strictStruct({ ...sandboxManifestBaseFields, kind: Schema.Literal("page-recognition") }),
	strictStruct({ ...sandboxManifestBaseFields, kind: Schema.Literal("assistant-program") }),
]);
export type SandboxManifest = Schema.Schema.Type<typeof sandboxManifestSchema>;
export const executionMetadataSchema = strictStruct({
	metadata: JsonValue,
	sandboxScriptId: nonEmptyString,
	startedAt: Schema.optional(nonEmptyString),
});
export type ExecutionMetadata = Schema.Schema.Type<typeof executionMetadataSchema>;
