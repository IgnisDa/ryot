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
const providerSlugForOperation = (output: CompiledPluginSandboxEntry) => {
	const segments = output.entry.slice(PLUGIN_PROVIDER_ROOT.length).split("/");
	return output.compiled.manifest.kind === "operation" &&
		output.entry.startsWith(PLUGIN_PROVIDER_ROOT) &&
		segments.length >= 2
		? { providerSlug: segments.slice(0, -1).join(".") }
		: {};
};

const derivedPluginScript = (output: CompiledPluginSandboxEntry) =>
	Schema.decodeUnknownEffect(PluginScript)({
		...output.compiled.manifest,
		...providerSlugForOperation(output),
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
