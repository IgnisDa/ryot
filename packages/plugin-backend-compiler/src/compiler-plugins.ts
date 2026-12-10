import type { CompiledCatalog } from "@ryot-io/i18n/catalog";
import type { CompilerWorkspaceOptions } from "@ryot-io/vite-compiler";
import { Effect, FileSystem } from "effect";

import {
	type CompiledBuiltInSandboxEntry,
	compileSandboxPackageEntries,
} from "./compiler-builtins";
import { pluginBackendCompilerDiagnostic, sandboxCompilationFailure } from "./compiler-diagnostics";
import type { SandboxTypeScriptSources } from "./compiler-project";
import type { SandboxEntryDeclaration } from "./compiler-validation";

export type CompiledPluginSandboxEntry = CompiledBuiltInSandboxEntry;

type PluginSandboxScriptEntry = SandboxEntryDeclaration & { readonly entry: string };

const sortedEntries = (scripts: ReadonlyArray<PluginSandboxScriptEntry>) =>
	scripts.map(({ entry }) => entry).sort();

export const compilePluginSandboxEntryPaths = (
	files: SandboxTypeScriptSources["files"],
	entries: ReadonlyArray<string>,
	declarations: ReadonlyMap<string, SandboxEntryDeclaration> = new Map(),
	catalog?: CompiledCatalog,
	workspaceOptions?: CompilerWorkspaceOptions,
) => {
	if (new Set(entries).size !== entries.length) {
		return sandboxCompilationFailure([
			pluginBackendCompilerDiagnostic("RYOT_PLUGIN_ENTRY", "Plugin script entries must be unique"),
		]);
	}
	return compileSandboxPackageEntries(
		{ files, entry: entries[0] ?? "" },
		entries,
		declarations,
		catalog,
		workspaceOptions,
	);
};

export const compilePluginSandboxSourceEntries = (
	files: SandboxTypeScriptSources["files"],
	scripts: ReadonlyArray<PluginSandboxScriptEntry>,
	catalog?: CompiledCatalog,
) =>
	compilePluginSandboxEntryPaths(
		files,
		sortedEntries(scripts),
		new Map(scripts.map(({ kind, entry }) => [entry, { kind }] as const)),
		catalog,
	);

const loadPluginSources = (packageRoot: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const paths = yield* fs
			.glob(["**/*.ts", "!**/*.test.ts", "!node_modules/**"], { root: packageRoot })
			.pipe(
				Effect.mapError((error) =>
					sandboxCompilationFailure([
						pluginBackendCompilerDiagnostic(
							"RYOT_PLUGIN_SOURCE",
							`Plugin sources could not be read: ${String(error)}`,
						),
					]),
				),
			);
		const files: Record<string, string> = {};
		for (const path of paths) {
			files[path] = yield* fs
				.readFileString(`${packageRoot}/${path}`)
				.pipe(
					Effect.mapError((error) =>
						sandboxCompilationFailure([
							pluginBackendCompilerDiagnostic(
								"RYOT_PLUGIN_SOURCE",
								`Plugin sources could not be read: ${String(error)}`,
							),
						]),
					),
				);
		}
		return files;
	});

export const compilePluginSandboxEntries = (
	packageRoot: string,
	scripts: ReadonlyArray<PluginSandboxScriptEntry>,
) =>
	Effect.gen(function* () {
		const files = yield* loadPluginSources(packageRoot);
		return yield* compilePluginSandboxSourceEntries(files, scripts);
	});
