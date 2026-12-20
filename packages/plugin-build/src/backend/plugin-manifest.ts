import { type PluginManifest, PluginScript } from "@ryot-io/contract/modules/plugins/manifest";
import type { CompiledCatalog } from "@ryot-io/i18n/catalog";
import { PLUGIN_SOURCE_MANIFEST_ENTRY } from "@ryot-io/plugin-archive/source";
import { utf8ByteLength } from "@ryot-io/ts-utils/bytes";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { posixPath } from "@ryot-io/ts-utils/posix-path";
import { Effect, Schema } from "effect";

import type { CompilerWorkspaceOptions } from "../vite/workspace";
import { prepareSandboxPackageSources } from "./builtins";
import { bundleSandboxPackage } from "./bundle";
import {
	asSandboxCompilationFailure,
	pluginBackendCompilerDiagnostic,
	sandboxCompilationFailure,
} from "./diagnostics";
import { SANDBOX_COMPILER_LIMITS } from "./limits";
import { type CompiledPluginSandboxEntry, compilePluginSandboxEntryPaths } from "./plugins";
import {
	createTypeScriptModuleProject,
	sandboxSourcePath,
	type SandboxTypeScriptSources,
} from "./project";
import {
	type CompiledPluginManifestModule,
	type CompiledPluginPackage,
	type CompiledSandboxModule,
	SANDBOX_COMPILED_FORMAT,
} from "./protocol";
import { inspectSandboxModuleImports } from "./source";
import { validateSandboxProjectDiagnostics } from "./validation";

export class PluginScriptCompileMismatch extends Schema.TaggedError<
	PluginScriptCompileMismatch,
	{ readonly brand: unique symbol }
>()("PluginScriptCompileMismatch", {
	entry: Schema.String,
	reason: Schema.Literals(["missing-output", "metadata-mismatch"]),
}) {}

const PLUGIN_SANDBOX_ENTRY_SUFFIX = ".sandbox.ts";
const PLUGIN_PROVIDER_ROOT = "backend/providers/";

const pluginSandboxEntryPaths = (files: SandboxTypeScriptSources["files"]) =>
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
	workspaceOptions?: CompilerWorkspaceOptions,
) {
	const entries = modulesByEntry(
		yield* compilePluginSandboxEntryPaths(
			files,
			pluginSandboxEntryPaths(files),
			new Map(),
			catalog,
			workspaceOptions,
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

const regionFiles = (files: SandboxTypeScriptSources["files"], roots: ReadonlyArray<string>) =>
	Object.fromEntries(
		Object.entries(files).filter(([path]) => roots.some((root) => path.startsWith(root))),
	);

/**
 * Compiles `manifest/plugin.ts` into one sandbox module, under the `manifest/` import policy. The
 * module is not a definition, so it has no definition shape or execution metadata.
 */
export const compilePluginManifestModule = Effect.fn("compilePluginManifestModule")(function* (
	files: SandboxTypeScriptSources["files"],
	catalog: CompiledCatalog,
	workspaceOptions?: CompilerWorkspaceOptions,
) {
	const { sources, dependencies } = yield* prepareSandboxPackageSources(
		{ entry: PLUGIN_SOURCE_MANIFEST_ENTRY, files: regionFiles(files, ["manifest/", "shared/"]) },
		[PLUGIN_SOURCE_MANIFEST_ENTRY],
		catalog,
	);
	const project = yield* createTypeScriptModuleProject(
		sources,
		dependencies.sdkEntries,
		dependencies.tsserverPath,
	).pipe(Effect.mapError(asSandboxCompilationFailure));
	const importDiagnostics = project.sourceFiles.flatMap((file) =>
		inspectSandboxModuleImports(file, sandboxSourcePath(file.fileName)),
	);
	if (importDiagnostics.length > 0) {
		return yield* sandboxCompilationFailure(importDiagnostics);
	}
	yield* validateSandboxProjectDiagnostics(project);
	const [output] = yield* bundleSandboxPackage(
		sources.files,
		[{ path: PLUGIN_SOURCE_MANIFEST_ENTRY }],
		dependencies.sdkEntries,
		1,
		workspaceOptions,
		false,
	);
	if (output === undefined) {
		return yield* sandboxCompilationFailure([
			pluginBackendCompilerDiagnostic(
				"RYOT_BUNDLE",
				`Compiler returned no output for ${PLUGIN_SOURCE_MANIFEST_ENTRY}`,
			),
		]);
	}
	if (utf8ByteLength(output.javascript) > SANDBOX_COMPILER_LIMITS.javascriptBytes) {
		return yield* sandboxCompilationFailure([
			{
				...pluginBackendCompilerDiagnostic(
					"RYOT_COMPILED_SIZE",
					`Compiled sandbox module exceeds ${SANDBOX_COMPILER_LIMITS.javascriptBytes} UTF-8 bytes`,
				),
				file: PLUGIN_SOURCE_MANIFEST_ENTRY,
			},
		]);
	}
	return {
		javascript: output.javascript,
		format: SANDBOX_COMPILED_FORMAT,
		runtimeImports: output.runtimeImports,
	} satisfies CompiledPluginManifestModule;
});

/** Each compile of a package job stages its own workspace beneath the job's. */
const regionWorkspace = (options: undefined | CompilerWorkspaceOptions, region: string) =>
	options?.jobId === undefined || options.parentPath === undefined
		? options
		: { jobId: region, parentPath: posixPath.join(options.parentPath, options.jobId) };

export const compilePluginScripts = Effect.fn("compilePluginScripts")(function* (
	files: SandboxTypeScriptSources["files"],
	catalog: CompiledCatalog,
	workspaceOptions?: CompilerWorkspaceOptions,
) {
	const derived = yield* derivePluginSandboxScripts(
		regionFiles(files, ["backend/", "shared/"]),
		catalog,
		workspaceOptions,
	);
	return {
		scripts: derived.map(({ script }) => script),
		compiledScripts: compiledPluginModules(derived),
	};
});

/**
 * Compiles a plugin package: its scripts from `backend/` and `shared/`, and its manifest module from
 * `manifest/` and `shared/`. Other sources are ignored.
 */
export const compilePluginPackage = Effect.fn("compilePluginPackage")(function* (
	files: SandboxTypeScriptSources["files"],
	catalog: CompiledCatalog,
	workspaceOptions?: CompilerWorkspaceOptions,
) {
	const scripts = yield* compilePluginScripts(
		files,
		catalog,
		regionWorkspace(workspaceOptions, "scripts"),
	);
	const manifestModule = yield* compilePluginManifestModule(
		files,
		catalog,
		regionWorkspace(workspaceOptions, "manifest"),
	);
	return { manifestModule, ...scripts } satisfies CompiledPluginPackage;
});
