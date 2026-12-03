import { type PluginManifest, PluginScript } from "@ryot-app/contract/modules/plugins/manifest";
import type { CompiledCatalog } from "@ryot-app/i18n/catalog";
import { stableStringify } from "@ryot-app/ts-utils/json";
import { Effect, Match, Schema } from "effect";

import { pluginBackendCompilerDiagnostic, sandboxCompilationFailure } from "./compiler-diagnostics";
import {
	type CompiledPluginSandboxEntry,
	compilePluginSandboxEntryPaths,
} from "./compiler-plugins";
import type { SandboxTypeScriptSources } from "./compiler-project";

export class PluginScriptCompileMismatch extends Schema.TaggedError<
	PluginScriptCompileMismatch,
	{ readonly brand: unique symbol }
>()("PluginScriptCompileMismatch", {
	entry: Schema.String,
	reason: Schema.Literals(["missing-output", "metadata-mismatch"]),
}) {}

export const pluginScriptCompileMismatchIssue = (error: PluginScriptCompileMismatch) =>
	Match.value(error.reason).pipe(
		Match.when("missing-output", () => `Compiler returned no output for ${error.entry}`),
		Match.when("metadata-mismatch", () => `Declared script metadata does not match ${error.entry}`),
		Match.exhaustive,
	);

const PLUGIN_SANDBOX_ENTRY_SUFFIX = ".sandbox.ts";

export const pluginSandboxEntryPaths = (files: SandboxTypeScriptSources["files"]) =>
	Object.keys(files)
		.filter((path) => path.endsWith(PLUGIN_SANDBOX_ENTRY_SUFFIX))
		.sort();

const derivedPluginScript = (output: CompiledPluginSandboxEntry) =>
	Schema.decodeUnknownEffect(PluginScript)({
		...output.compiled.manifest,
		entry: output.entry,
	}).pipe(
		Effect.catch((error) =>
			sandboxCompilationFailure([
				{ ...pluginBackendCompilerDiagnostic("RYOT_MANIFEST", String(error)), file: output.entry },
			]),
		),
	);

/** `catalog` is the source-locale catalog the compiler generates the `catalogMessage` builder from. */
export const derivePluginSandboxScripts = Effect.fn("derivePluginSandboxScripts")(function* (
	files: SandboxTypeScriptSources["files"],
	catalog: CompiledCatalog,
) {
	const compiled = yield* compilePluginSandboxEntryPaths(
		files,
		pluginSandboxEntryPaths(files),
		new Map(),
		catalog,
	);
	const kinds = new Map(
		compiled.map(({ compiled: { manifest } }) => [manifest.slug, manifest.kind]),
	);
	const nonOperationTargets = compiled.flatMap(({ entry, compiled: { manifest } }) =>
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
	return yield* Effect.forEach(compiled, (output) =>
		derivedPluginScript(output).pipe(
			Effect.map((script) => ({ script, source: output.source, compiled: output.compiled })),
		),
	);
});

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
		return Effect.succeed({ script, source: output.source, compiled: output.compiled });
	});
});
