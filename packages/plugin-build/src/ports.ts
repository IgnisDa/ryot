import type {
	AuthoredPluginManifest,
	PluginScript,
} from "@ryot-io/contract/modules/plugins/manifest";
import type { PluginPackageReference } from "@ryot-io/contract/modules/plugins/references";
import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { CompiledCatalog } from "@ryot-io/i18n/catalog";
import type { PluginArchiveCompiledScript } from "@ryot-io/plugin-archive";
import type { PluginClientArtifact } from "@ryot-io/plugin-client-contract";
import { Context, type Effect } from "effect";

import type { PluginBuildFailure, PluginBuildUnavailable } from "./diagnostics";

export type PluginLintSource = { readonly path: string; readonly content: string };

export type PluginDependencySource = {
	readonly exports: ClientExportEntries;
	readonly files: Readonly<Record<string, Uint8Array>>;
};

export type PluginLintInput = {
	readonly messagesModule: string;
	readonly sources: ReadonlyArray<PluginLintSource>;
	readonly dependencies: {
		readonly files: Readonly<Record<string, string>>;
		readonly paths: Readonly<Record<string, string>>;
	};
};

export type PluginBackendCompilation = {
	readonly scripts: ReadonlyArray<PluginScript>;
	readonly compiledScripts: ReadonlyArray<PluginArchiveCompiledScript>;
	/** The compiled `manifest/plugin.ts`, a sandbox module, with the runtime modules it imports. */
	readonly manifestModule: {
		readonly javascript: string;
		readonly runtimeImports: ReadonlyArray<string>;
	};
};

type PluginDependencies = NonNullable<AuthoredPluginManifest["dependencies"]>;

type ClientExport = NonNullable<NonNullable<AuthoredPluginManifest["client"]>["exports"]>[string];

type ClientExportEntries = Readonly<
	Record<string, { readonly entry: string; readonly kind: ClientExport["kind"] }>
>;

export class PluginSourceLinter extends Context.Service<
	PluginSourceLinter,
	{
		readonly lint: (
			input: PluginLintInput,
		) => Effect.Effect<void, PluginBuildFailure | PluginBuildUnavailable>;
	}
>()("@ryot-io/plugin-build/ports/PluginSourceLinter") {}

/**
 * Runs a module's default export through `declarationFragment` from
 * `@ryot-io/plugin-backend-sdk/declaration` and returns the fragment as untrusted JSON. `entry` is
 * `manifest/plugin.ts` or a script entry; `backend` is the compilation those scripts come from.
 */
export class PluginDeclarer extends Context.Service<
	PluginDeclarer,
	{
		readonly declare: (
			entry: string,
			backend: PluginBackendCompilation,
		) => Effect.Effect<unknown, PluginBuildFailure | PluginBuildUnavailable>;
	}
>()("@ryot-io/plugin-build/ports/PluginDeclarer") {}

/**
 * Finds the plugin a dependency resolves to for this build, with its client exports and its
 * `client/` and `shared/` sources, or `undefined` when it is unavailable.
 */
export class PluginDependencySources extends Context.Service<
	PluginDependencySources,
	{
		readonly resolve: (
			reference: PluginPackageReference,
		) => Effect.Effect<
			undefined | PluginDependencySource,
			PluginBuildFailure | PluginBuildUnavailable
		>;
	}
>()("@ryot-io/plugin-build/ports/PluginDependencySources") {}

/**
 * Compiles the `backend/` and `shared/` sources into the plugin's scripts and their modules, and the
 * `manifest/` and `shared/` sources into the manifest module.
 */
export class PluginBackendCompiler extends Context.Service<
	PluginBackendCompiler,
	{
		readonly compile: (input: {
			readonly catalog: CompiledCatalog;
			readonly files: Readonly<Record<string, string>>;
		}) => Effect.Effect<PluginBackendCompilation, PluginBuildFailure | PluginBuildUnavailable>;
	}
>()("@ryot-io/plugin-build/ports/PluginBackendCompiler") {}

/** Compiles the `client/` and `shared/` sources into the plugin's client artifact. */
export class PluginClientCompiler extends Context.Service<
	PluginClientCompiler,
	{
		readonly compile: (input: {
			readonly catalog: CompiledCatalog;
			readonly packageId: PluginPackageId;
			readonly clientDeclarationHash: string;
			readonly publicExports: ClientExportEntries;
			readonly pluginDependencies: PluginDependencies;
			readonly files: Readonly<Record<string, Uint8Array>>;
			readonly dependencySources: Readonly<
				Record<string, PluginDependencySource & { readonly catalog: CompiledCatalog }>
			>;
		}) => Effect.Effect<PluginClientArtifact, PluginBuildFailure | PluginBuildUnavailable>;
	}
>()("@ryot-io/plugin-build/ports/PluginClientCompiler") {}
