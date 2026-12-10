import { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { manifestTextIssues } from "@ryot-io/contract/modules/plugins/manifest-text-issues";
import { duplicateStoredScriptSlug } from "@ryot-io/contract/modules/plugins/provider-inputs";
import { PLUGIN_ARCHIVE_LIMITS } from "@ryot-io/plugin-archive";
import {
	isPluginManifestSource,
	PLUGIN_SOURCE_MANIFEST_ENTRY,
	type PluginSourceTree,
	pluginSourceTreeIssues,
} from "@ryot-io/plugin-archive/source";
import { clientDeclarationHash, isPluginSourceFile } from "@ryot-io/plugin-client-contract";
import { jsonByteLength } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Effect, Schema } from "effect";

import { compilePluginCatalogs, sourceTexts } from "./catalogs";
import { assembleDeclaredManifest } from "./declarations";
import { buildError, catalogPluginDiagnostic, pluginBuildFailure } from "./diagnostics";
import {
	type PluginBackendCompilation,
	PluginBackendCompiler,
	PluginClientCompiler,
	PluginDeclarer,
} from "./ports";

// Declarations assemble the manifest, so together they get the archived manifest's budget.
const DECLARED_BYTES_LIMIT = PLUGIN_ARCHIVE_LIMITS.maxManifestBytes;

/** Declares `manifest/plugin.ts` and each script entry in turn, within the declared bytes limit. */
const declarePackage = Effect.fnUntraced(function* (backend: PluginBackendCompilation) {
	const declarer = yield* PluginDeclarer;
	let declaredBytes = 0;
	const declare = Effect.fnUntraced(function* (entry: string) {
		const fragment = yield* declarer.declare(entry, backend);
		declaredBytes += jsonByteLength(fragment) ?? Number.POSITIVE_INFINITY;
		if (declaredBytes > DECLARED_BYTES_LIMIT) {
			return yield* pluginBuildFailure([
				buildError(
					"declare",
					"declarations-bytes-exceeded",
					`Declarations exceed ${DECLARED_BYTES_LIMIT} UTF-8 bytes in total`,
					entry,
				),
			]);
		}
		return { entry, fragment };
	});
	return {
		manifest: yield* declare(PLUGIN_SOURCE_MANIFEST_ENTRY),
		scripts: yield* Effect.forEach(backend.scripts, ({ entry }) => declare(entry)),
	};
});

const compilerSources = (tree: PluginSourceTree, roots: ReadonlyArray<string>) =>
	Object.keys(tree)
		.filter(
			(path) =>
				(isPluginManifestSource(path) || isPluginSourceFile(path)) &&
				roots.some((root) => path.startsWith(root)),
		)
		.sort(compareCodeUnits);

const validateSourceTree = (tree: PluginSourceTree) => {
	const issues = pluginSourceTreeIssues(tree).map(({ code, path, message }) =>
		buildError("source", code, message, path),
	);
	if (!Object.hasOwn(tree, PLUGIN_SOURCE_MANIFEST_ENTRY)) {
		issues.push(
			buildError("source", "missing-manifest", `The source has no ${PLUGIN_SOURCE_MANIFEST_ENTRY}`),
		);
	}
	return issues.length > 0 ? Effect.fail(pluginBuildFailure(issues)) : Effect.void;
};

/**
 * Builds a plugin from its source tree: compiles its catalogs, backend and client, declares the
 * manifest from `manifest/plugin.ts` and the script definitions, and runs the checks that need the
 * whole build. The manifest records `ryotRelease`. Failures carry bounded diagnostics; `warnings`
 * are the diagnostics of a successful build.
 */
export const buildPluginSource = Effect.fn("buildPluginSource")(function* (input: {
	readonly ryotRelease: string;
	readonly tree: PluginSourceTree;
}) {
	const { tree } = input;
	yield* validateSourceTree(tree);
	const messages = yield* compilePluginCatalogs(tree);
	const backendFiles = yield* sourceTexts(
		tree,
		compilerSources(tree, ["backend/", "manifest/", "shared/"]),
	);
	const backend = yield* (yield* PluginBackendCompiler).compile({
		catalog: messages.source,
		files: Object.fromEntries(backendFiles.map(({ path, content }) => [path, content])),
	});
	const fragments = yield* declarePackage(backend);
	const declared = yield* assembleDeclaredManifest(
		fragments.manifest,
		fragments.scripts,
		backend.scripts,
	);
	const { scripts } = backend;
	const textIssues = manifestTextIssues({ ...declared, scripts }, messages.source)
		.map(catalogPluginDiagnostic)
		.filter(({ severity }) => severity === "error");
	if (textIssues.length > 0) {
		return yield* pluginBuildFailure(textIssues);
	}
	const misplacedEntry = Object.values(declared.client?.exports ?? {}).find(
		({ entry }) => !entry.startsWith("client/entries/"),
	);
	if (misplacedEntry !== undefined) {
		return yield* pluginBuildFailure([
			buildError(
				"validate",
				"client-entry-misplaced",
				`Client export entries must live under client/entries/: ${misplacedEntry.entry}`,
				misplacedEntry.entry,
			),
		]);
	}
	const compiledClient =
		declared.client === undefined
			? undefined
			: yield* (yield* PluginClientCompiler).compile({
					catalog: messages.source,
					packageId: declared.metadata.packageId,
					pluginDependencies: declared.dependencies ?? {},
					clientDeclarationHash: clientDeclarationHash(declared.client),
					publicExports: Object.fromEntries(
						Object.entries(declared.client.exports ?? {}).map(([name, declaration]) => [
							name,
							{ kind: declaration.kind, entry: declaration.entry },
						]),
					),
					files: Object.fromEntries(
						compilerSources(tree, ["client/", "shared/"]).flatMap((path) => {
							const contents = tree[path];
							return contents === undefined ? [] : [[path, contents]];
						}),
					),
				});
	const manifest = yield* Schema.decodeEffect(PluginManifest)({
		...declared,
		scripts,
		ryotRelease: input.ryotRelease,
	}).pipe(
		Effect.mapError((error) =>
			pluginBuildFailure([
				buildError("validate", "invalid-manifest", `Invalid plugin manifest: ${String(error)}`),
			]),
		),
	);
	const duplicateScript = duplicateStoredScriptSlug(manifest.scripts);
	if (duplicateScript !== undefined) {
		return yield* pluginBuildFailure([
			buildError("validate", "duplicate-script", `Duplicate script slug: ${duplicateScript}`),
		]);
	}
	return {
		manifest,
		compiledClient,
		catalogs: messages.catalogs,
		warnings: messages.warnings,
		compiledScripts: backend.compiledScripts,
	};
});
