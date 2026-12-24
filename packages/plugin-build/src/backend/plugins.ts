import type { CompiledCatalog } from "@ryot-io/i18n/catalog";

import type { CompilerWorkspaceOptions } from "../vite/workspace";
import { type CompiledBuiltInSandboxEntry, compileSandboxPackageEntries } from "./builtins";
import { pluginBackendCompilerDiagnostic, sandboxCompilationFailure } from "./diagnostics";
import type { SandboxTypeScriptSources } from "./project";
import type { SandboxEntryDeclaration } from "./validation";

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
