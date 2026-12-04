import { type PluginManifest, PluginScript } from "@ryot-app/contract/modules/plugins/manifest";
import type { CompiledCatalog } from "@ryot-app/i18n/catalog";
import { stableStringify } from "@ryot-app/ts-utils/json";
import { Effect, Schema } from "effect";

import { pluginBackendCompilerDiagnostic, sandboxCompilationFailure } from "./compiler-diagnostics";
import {
	type CompiledPluginSandboxEntry,
	compilePluginSandboxEntryPaths,
} from "./compiler-plugins";
import type { SandboxTypeScriptSources } from "./compiler-project";
import type { CompiledSandboxModule } from "./compiler-protocol";

export class PluginScriptCompileMismatch extends Schema.TaggedError<
	PluginScriptCompileMismatch,
	{ readonly brand: unique symbol }
>()("PluginScriptCompileMismatch", {
	entry: Schema.String,
	reason: Schema.Literals(["missing-output", "metadata-mismatch"]),
}) {}

const PLUGIN_SANDBOX_ENTRY_SUFFIX = ".sandbox.ts";
const PLUGIN_PROVIDER_ROOT = "backend/providers/";

export const pluginSandboxEntryPaths = (files: SandboxTypeScriptSources["files"]) =>
	Object.keys(files)
		.filter((path) => path.endsWith(PLUGIN_SANDBOX_ENTRY_SUFFIX))
		.sort();

/** An operation in a provider's directory runs as that provider, whose slug its path spells. */
const providerSlugForOperation = (entry: string, manifest: CompiledSandboxModule["manifest"]) => {
	const segments = entry.slice(PLUGIN_PROVIDER_ROOT.length).split("/");
	return manifest.kind === "operation" &&
		entry.startsWith(PLUGIN_PROVIDER_ROOT) &&
		segments.length >= 2
		? { providerSlug: segments.slice(0, -1).join(".") }
		: {};
};

const entryManifest = ({ first, modules }: EntryModules) => {
	const { manifest } = first.compiled;
	return manifest.kind === "provider"
		? {
				...manifest,
				providerOperations: modules.flatMap(({ operation }) => (operation ? [operation] : [])),
				runtimeImports: [
					...new Set(modules.flatMap(({ compiled }) => compiled.manifest.runtimeImports)),
				].sort(),
			}
		: manifest;
};

const derivedPluginScript = (entry: string, modules: EntryModules) => {
	const manifest = entryManifest(modules);
	return Schema.decodeUnknownEffect(PluginScript)({
		...manifest,
		...providerSlugForOperation(entry, manifest),
		entry,
	}).pipe(
		Effect.catch((error) =>
			sandboxCompilationFailure([
				{ ...pluginBackendCompilerDiagnostic("RYOT_MANIFEST", String(error)), file: entry },
			]),
		),
	);
};

type EntryModules = {
	readonly first: CompiledPluginSandboxEntry;
	readonly modules: ReadonlyArray<CompiledPluginSandboxEntry>;
};

const modulesByEntry = (compiled: ReadonlyArray<CompiledPluginSandboxEntry>) => {
	const byEntry = new Map<string, EntryModules>();
	for (const output of compiled) {
		const grouped = byEntry.get(output.entry);
		byEntry.set(
			output.entry,
			grouped
				? { ...grouped, modules: [...grouped.modules, output] }
				: { first: output, modules: [output] },
		);
	}
	return [...byEntry.entries()];
};

/** `catalog` is the source-locale catalog the compiler generates the `catalogMessage` builder from. */
export const derivePluginSandboxScripts = Effect.fn("derivePluginSandboxScripts")(function* (
	files: SandboxTypeScriptSources["files"],
	catalog: CompiledCatalog,
) {
	const entries = modulesByEntry(
		yield* compilePluginSandboxEntryPaths(
			files,
			pluginSandboxEntryPaths(files),
			new Map(),
			catalog,
		),
	);
	const kinds = new Map(
		entries.map(([, { first }]) => [first.compiled.manifest.slug, first.compiled.manifest.kind]),
	);
	const nonOperationTargets = entries.flatMap(
		([
			entry,
			{
				first: {
					compiled: { manifest },
				},
			},
		]) =>
			manifest.executableDependencies.flatMap(({ kind, slug }) =>
				kind === "operation" && kinds.has(slug) && kinds.get(slug) !== "operation"
					? [
							{
								...pluginBackendCompilerDiagnostic(
									"RYOT_DEPENDENCY",
									`step.activity target "${slug}" must be defined with defineOperation`,
								),
								file: entry,
							},
						]
					: [],
			),
	);
	if (nonOperationTargets.length > 0) {
		return yield* sandboxCompilationFailure(nonOperationTargets);
	}
	return yield* Effect.forEach(entries, ([entry, grouped]) =>
		derivedPluginScript(entry, grouped).pipe(
			Effect.map((script) => ({ script, modules: grouped.modules, source: grouped.first.source })),
		),
	);
});

export const compiledPluginModules = (
	scripts: ReadonlyArray<{
		readonly script: PluginScript;
		readonly modules: ReadonlyArray<CompiledPluginSandboxEntry>;
	}>,
) =>
	scripts.flatMap(({ script, modules }) =>
		modules.map(({ compiled, operation }) => ({
			entry: script.entry,
			format: compiled.format,
			javascript: compiled.javascript,
			...(operation ? { operation } : {}),
		})),
	);

export const compilePluginManifestScripts = Effect.fn("compilePluginManifestScripts")(function* (
	manifest: PluginManifest,
	files: SandboxTypeScriptSources["files"],
	catalog: CompiledCatalog,
) {
	const derived = yield* derivePluginSandboxScripts(files, catalog);
	const derivedByEntry = new Map(derived.map((output) => [output.script.entry, output]));
	return yield* Effect.forEach(manifest.scripts, (script) => {
		const output = derivedByEntry.get(script.entry);
		if (!output) {
			return Effect.fail(
				new PluginScriptCompileMismatch({ entry: script.entry, reason: "missing-output" }),
			);
		}
		if (stableStringify(script) !== stableStringify(output.script)) {
			return Effect.fail(
				new PluginScriptCompileMismatch({ entry: script.entry, reason: "metadata-mismatch" }),
			);
		}
		return Effect.succeed({ script, source: output.source, modules: output.modules });
	});
});
