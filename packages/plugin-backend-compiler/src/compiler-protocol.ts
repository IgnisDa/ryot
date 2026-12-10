import { SandboxExecutionMetadata } from "@ryot-io/contract/modules/plugins/execution-metadata";
import { PluginScript } from "@ryot-io/contract/modules/plugins/manifest";
import { PluginProviderOperation } from "@ryot-io/contract/modules/plugins/provider-inputs";
import { CompiledCatalog } from "@ryot-io/i18n/catalog";
import type { SandboxManifest } from "@ryot-io/plugin-backend-sdk/core";
import { Schema } from "effect";

import { PluginBackendCompilerFailure } from "./compiler-diagnostics";

export const SANDBOX_COMPILED_FORMAT = 1 as const;

export type CompiledSandboxModule = {
	readonly javascript: string;
	readonly format: typeof SANDBOX_COMPILED_FORMAT;
	readonly manifest: SandboxManifest & SandboxExecutionMetadata;
};

export const CompiledPluginManifestModule = Schema.Struct({
	javascript: Schema.String,
	format: Schema.Literal(SANDBOX_COMPILED_FORMAT),
	runtimeImports: SandboxExecutionMetadata.fields.runtimeImports,
});

/** The compiled `manifest/plugin.ts` with the runtime modules it imports. */
export type CompiledPluginManifestModule = typeof CompiledPluginManifestModule.Type;

const workspaceFields = { workspaceJobId: Schema.String, workspaceParentPath: Schema.String };

const CompilerWorkerScriptRequest = Schema.Struct({
	...workspaceFields,
	source: Schema.String,
	kind: Schema.Literal("script"),
});

const CompilerWorkerPackageRequest = Schema.Struct({
	...workspaceFields,
	catalog: CompiledCatalog,
	kind: Schema.Literal("package"),
	files: Schema.Record(Schema.String, Schema.String),
});

export const CompilerWorkerRequest = Schema.Union([
	CompilerWorkerScriptRequest,
	CompilerWorkerPackageRequest,
]);

export type CompilerWorkerRequest = typeof CompilerWorkerRequest.Type;

export const CompilerWorkerSuccessValue = Schema.Struct({
	manifest: Schema.Unknown,
	javascript: Schema.String,
	format: Schema.Literal(SANDBOX_COMPILED_FORMAT),
});

export const CompilerWorkerPackageValue = Schema.Struct({
	scripts: Schema.Array(PluginScript),
	manifestModule: CompiledPluginManifestModule,
	compiledScripts: Schema.Array(
		Schema.Struct({
			entry: Schema.String,
			javascript: Schema.String,
			operation: Schema.optionalKey(PluginProviderOperation),
		}),
	),
});

export type CompiledPluginPackage = typeof CompilerWorkerPackageValue.Type;

const CompilerWorkerFailure = Schema.Struct({
	success: Schema.Literal(false),
	error: PluginBackendCompilerFailure,
});

const compilerWorkerResponse = <Value extends Schema.Top>(value: Value) =>
	Schema.Union([Schema.Struct({ value, success: Schema.Literal(true) }), CompilerWorkerFailure]);

export const CompilerWorkerScriptResponse = compilerWorkerResponse(CompilerWorkerSuccessValue);

export const CompilerWorkerPackageResponse = compilerWorkerResponse(CompilerWorkerPackageValue);

export const compilerWorkerFailure = (error: PluginBackendCompilerFailure) =>
	({ error, success: false }) as const;

export const compilerWorkerSuccess = <Value>(value: Value) => ({ value, success: true }) as const;
