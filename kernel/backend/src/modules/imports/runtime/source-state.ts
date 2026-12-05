import { SandboxScriptId } from "@ryot-app/contract/schema/brands";
import { JsonValue } from "@ryot-app/contract/schema/json";
import { configValuesSchema, integrationRecordSchema } from "@ryot-app/plugin-backend-sdk/core";
import { Schema } from "effect";

import { ScriptPluginRevision } from "#modules/scripts/authorization/principal";

export const ImportIntegrationExecutionSettings = Schema.Struct({
	minimumProgress: integrationRecordSchema.fields.minimumProgress,
	maximumProgress: integrationRecordSchema.fields.maximumProgress,
	providerSpecifics: integrationRecordSchema.fields.providerSpecifics,
});

export const ImportSourceExecutionSettings = Schema.Struct({
	userSettings: configValuesSchema,
	integration: Schema.optional(ImportIntegrationExecutionSettings),
});
export type ImportSourceExecutionSettings = typeof ImportSourceExecutionSettings.Type;

/** What a run's source script needs: a plugin source's pinned revision and installation, or none for a kernel source. */
export const ImportSourceState = Schema.Struct({
	source: Schema.String,
	workflowScriptId: SandboxScriptId,
	pluginId: Schema.NullOr(Schema.String),
	executionSettings: ImportSourceExecutionSettings,
	pluginInstallationId: Schema.NullOr(Schema.String),
	pluginRevision: Schema.NullOr(ScriptPluginRevision),
	sourcePayload: Schema.Record(Schema.String, JsonValue),
	namedArtifactPaths: Schema.Record(Schema.String, Schema.String),
});
export type ImportSourceState = typeof ImportSourceState.Type;
