import {
	AutomationAfterInputProjection,
	AutomationPolicyInputProjection,
} from "@ryot-app/contract/modules/automations/lifecycle";
import type { AuthoredAppSchema } from "@ryot-app/contract/modules/plugins/manifest-text";
import {
	ProviderEntityInputs,
	ProviderRelatedInputs,
} from "@ryot-app/contract/modules/plugins/provider-inputs";
import { Schema } from "@ryot-app/plugin-backend-sdk/effect";

import { jsonValueSchema, strictStruct } from "../wire";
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
	strictStruct({
		...sandboxManifestBaseFields,
		kind: Schema.Literal("script"),
		activity: Schema.optional(Schema.Literal(true)),
	}),
	strictStruct({
		...sandboxManifestBaseFields,
		kind: Schema.Literal("provider"),
		searchOptionsSchema: Schema.optional(appSchema),
		assetInputs: Schema.optional(ProviderEntityInputs),
		relatedInputs: Schema.optional(ProviderRelatedInputs),
		translationInputs: Schema.optional(ProviderEntityInputs),
	}),
	strictStruct({ ...sandboxManifestBaseFields, kind: Schema.Literal("operation") }),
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
	strictStruct({ ...sandboxManifestBaseFields, kind: Schema.Literal("workflow") }),
]);
/** A script a workflow calls with `step.activity`, defined with `defineActivity`. */
export type ActivityManifest = ScriptManifest & { readonly activity: true };
export type SandboxManifest = Schema.Schema.Type<typeof sandboxManifestSchema>;
export type ScriptManifest = Extract<SandboxManifest, { readonly kind: "script" }>;
export type WorkflowManifest = Extract<SandboxManifest, { readonly kind: "workflow" }>;
export type OperationManifest = Extract<SandboxManifest, { readonly kind: "operation" }>;
export const executionMetadataSchema = strictStruct({
	metadata: jsonValueSchema,
	sandboxScriptId: nonEmptyString,
	startedAt: Schema.optional(nonEmptyString),
});
export type ExecutionMetadata = Schema.Schema.Type<typeof executionMetadataSchema>;
