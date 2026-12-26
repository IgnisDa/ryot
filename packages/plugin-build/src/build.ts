import {
	type AuthoredPluginManifest,
	PluginManifest,
} from "@ryot-io/contract/modules/plugins/manifest";
import { manifestTextIssues } from "@ryot-io/contract/modules/plugins/manifest-text-issues";
import { PLUGIN_DEPENDENCY_LIMITS } from "@ryot-io/contract/modules/plugins/manifest/metadata";
import { duplicateStoredScriptSlug } from "@ryot-io/contract/modules/plugins/provider-inputs";
import type { PluginPackageReference } from "@ryot-io/contract/modules/plugins/references";
import type { PluginDiagnostic } from "@ryot-io/contract/modules/plugins/schemas";
import {
	isPluginManifestSource,
	PLUGIN_SOURCE_MANIFEST_ENTRY,
	type PluginSourceTree,
	pluginSourceTreeIssues,
} from "@ryot-io/plugin-archive/source";
import { clientDeclarationHash, isPluginSourceFile } from "@ryot-io/plugin-client-contract";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Effect, Result, Schema } from "effect";

import { compilePluginCatalogs, sourceCatalog, sourceTexts } from "./catalogs";
import {
	dependencySourceKey,
	dependencySourceLayout,
	stageDependencySource,
} from "./client/dependency-staging";
import type { PreparedDependencySource } from "./client/input";
import { declareCompiledPlugin } from "./compiled-declarations";
import { buildError, catalogPluginDiagnostic, pluginBuildFailure } from "./diagnostics";
import { LINTED_SOURCE_ROOTS, lintPluginSources } from "./lint";
import { PluginBackendCompiler, PluginClientCompiler, PluginDependencySources } from "./ports";

const compilerSources = (tree: PluginSourceTree, roots: ReadonlyArray<string>) =>
	Object.keys(tree)
		.filter(
			(path) =>
				(isPluginManifestSource(path) || isPluginSourceFile(path)) &&
				roots.some((root) => path.startsWith(root)),
		)
		.sort(compareCodeUnits);

export const pluginBackendSourceTexts = Effect.fnUntraced(function* (tree: PluginSourceTree) {
	const files = yield* sourceTexts(
		tree,
		compilerSources(tree, ["backend/", "manifest/", "shared/"]),
	);
	return Object.fromEntries(files.map(({ path, content }) => [path, content]));
});

const sourceFiles = (tree: PluginSourceTree, roots: ReadonlyArray<string>) =>
	Object.fromEntries(
		compilerSources(tree, roots).flatMap((path) => {
			const contents = tree[path];
			return contents === undefined ? [] : [[path, contents]];
		}),
	);

const TYPESCRIPT_SOURCE = /\.tsx?$/;

const resolveDependencySources = Effect.fnUntraced(function* (
	dependencies: NonNullable<AuthoredPluginManifest["dependencies"]>,
) {
	const { resolve } = yield* PluginDependencySources;
	let totalBytes = 0;
	const resolvePackage = Effect.fnUntraced(function* (reference: PluginPackageReference) {
		const source = yield* resolve(reference);
		if (source === undefined) {
			return {
				code: "dependency-unavailable",
				problem: "is not an active plugin available to this build",
			};
		}
		const catalog =
			source.catalog === undefined
				? yield* Effect.result(sourceCatalog(source.files))
				: Result.succeed(source.catalog);
		const invalidCatalog = {
			code: "dependency-catalog-invalid",
			problem: "has an invalid message catalog",
		};
		if (Result.isFailure(catalog)) {
			return invalidCatalog;
		}
		const staged = stageDependencySource(source, catalog.success);
		if (Result.isFailure(staged)) {
			return staged.failure === "catalog"
				? invalidCatalog
				: {
						code: "dependency-source-invalid",
						problem: "has TypeScript sources that are not valid UTF-8",
					};
		}
		const { bytes, prepared } = staged.success;
		if (bytes > PLUGIN_DEPENDENCY_LIMITS.sourceBytes) {
			return {
				code: "dependency-too-large",
				problem: `has more than ${PLUGIN_DEPENDENCY_LIMITS.sourceBytes} bytes of TypeScript sources and messages`,
			};
		}
		totalBytes += bytes;
		if (totalBytes > PLUGIN_DEPENDENCY_LIMITS.totalSourceBytes) {
			return yield* pluginBuildFailure([
				buildError(
					"validate",
					"dependency-too-large",
					`Dependencies have more than ${PLUGIN_DEPENDENCY_LIMITS.totalSourceBytes} bytes of TypeScript sources and messages in total`,
				),
			]);
		}
		return prepared;
	});
	const packages = new Map<string, Effect.Success<ReturnType<typeof resolvePackage>>>();
	const problems: PluginDiagnostic[] = [];
	const sources: Record<string, PreparedDependencySource> = {};
	for (const [alias, reference] of Object.entries(dependencies)) {
		const key = dependencySourceKey(reference);
		const resolved = packages.get(key) ?? (yield* resolvePackage(reference));
		packages.set(key, resolved);
		if ("problem" in resolved) {
			problems.push(
				buildError(
					"validate",
					resolved.code,
					`Dependency "${alias}" (${reference.scope} ${reference.packageId}) ${resolved.problem}`,
				),
			);
		} else {
			sources[key] = resolved;
		}
	}
	if (problems.length > 0) {
		return yield* pluginBuildFailure(problems);
	}
	return sources;
});

export const validatePluginSourceTree = (tree: PluginSourceTree) => {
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

export const preparePluginSource = Effect.fn("preparePluginSource")(function* (
	tree: PluginSourceTree,
) {
	yield* validatePluginSourceTree(tree);
	return { tree, messages: yield* compilePluginCatalogs(tree) };
});

export const buildPreparedPluginSource = Effect.fn("buildPreparedPluginSource")(function* (
	{ tree, messages }: Effect.Success<ReturnType<typeof preparePluginSource>>,
	ryotRelease: string,
) {
	const backend = yield* (yield* PluginBackendCompiler).compile({
		catalog: messages.source,
		files: yield* pluginBackendSourceTexts(tree),
	});
	const declared = yield* declareCompiledPlugin(backend);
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
	const dependencies = declared.dependencies ?? {};
	const resolvedDependencies =
		declared.client === undefined || Object.keys(dependencies).length === 0
			? {}
			: yield* resolveDependencySources(dependencies);
	const compiledClient =
		declared.client === undefined
			? undefined
			: yield* (yield* PluginClientCompiler).compile({
					catalog: messages.source,
					pluginDependencies: dependencies,
					packageId: declared.metadata.packageId,
					dependencySources: resolvedDependencies,
					files: sourceFiles(tree, ["client/", "shared/"]),
					clientDeclarationHash: clientDeclarationHash(declared.client),
					publicExports: Object.fromEntries(
						Object.entries(declared.client.exports ?? {}).map(([name, declaration]) => [
							name,
							{ kind: declaration.kind, entry: declaration.entry },
						]),
					),
				});
	yield* lintPluginSources({
		messagesModule: messages.module,
		dependencies: dependencySourceLayout(dependencies, resolvedDependencies),
		sources: yield* sourceTexts(
			tree,
			compilerSources(tree, LINTED_SOURCE_ROOTS).filter((path) => TYPESCRIPT_SOURCE.test(path)),
		),
	});
	const manifest = yield* Schema.decodeEffect(PluginManifest)({
		...declared,
		scripts,
		ryotRelease,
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

export const buildPluginSource = Effect.fn("buildPluginSource")(function* (input: {
	readonly ryotRelease: string;
	readonly tree: PluginSourceTree;
}) {
	return yield* buildPreparedPluginSource(
		yield* preparePluginSource(input.tree),
		input.ryotRelease,
	);
});
