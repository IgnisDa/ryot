import {
	type AuthoredPluginManifest,
	PLUGIN_DEPENDENCY_LIMITS,
	PluginManifest,
} from "@ryot-io/contract/modules/plugins/manifest";
import { manifestTextIssues } from "@ryot-io/contract/modules/plugins/manifest-text-issues";
import { duplicateStoredScriptSlug } from "@ryot-io/contract/modules/plugins/provider-inputs";
import type { PluginPackageReference } from "@ryot-io/contract/modules/plugins/references";
import type { PluginDiagnostic } from "@ryot-io/contract/modules/plugins/schemas";
import type { CompiledCatalog } from "@ryot-io/i18n/catalog";
import { PLUGIN_ARCHIVE_LIMITS } from "@ryot-io/plugin-archive";
import {
	isPluginManifestSource,
	PLUGIN_SOURCE_MANIFEST_ENTRY,
	type PluginSourceTree,
	pluginSourceTreeIssues,
} from "@ryot-io/plugin-archive/source";
import {
	isStagedDependencySource,
	stageDependencySources,
} from "@ryot-io/plugin-client-compiler/dependency-staging";
import { clientDeclarationHash, isPluginSourceFile } from "@ryot-io/plugin-client-contract";
import { jsonByteLength } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Effect, Result, Schema } from "effect";

import { compilePluginCatalogs, sourceCatalog, sourceTexts } from "./catalogs";
import { assembleDeclaredManifest } from "./declarations";
import { buildError, catalogPluginDiagnostic, pluginBuildFailure } from "./diagnostics";
import { LINTED_SOURCE_ROOTS, lintPluginSources } from "./lint";
import {
	type PluginBackendCompilation,
	PluginBackendCompiler,
	PluginClientCompiler,
	PluginDeclarer,
	type PluginDependencySource,
	PluginDependencySources,
	type PluginLintInput,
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

const sourceFiles = (tree: PluginSourceTree, roots: ReadonlyArray<string>) =>
	Object.fromEntries(
		compilerSources(tree, roots).flatMap((path) => {
			const contents = tree[path];
			return contents === undefined ? [] : [[path, contents]];
		}),
	);

const TYPESCRIPT_SOURCE = /\.tsx?$/;

const dependencyKey = ({ scope, packageId }: PluginPackageReference) => `${scope}:${packageId}`;

type StagedDependency = PluginDependencySource & { readonly catalog: CompiledCatalog };

/**
 * Resolves each dependency package once, in declaration order, and stages it as the client compiler
 * does, for every alias that names it. A package's staged bytes count toward the per-dependency and
 * total limits, and resolution stops at the package that exceeds the total. Each alias of a package
 * that is unavailable, has an invalid catalog or exceeds its own limit gets a `validate`-phase
 * diagnostic. Returns the client compiler's dependency sources and the staged files and alias paths.
 */
const resolveDependencySources = Effect.fnUntraced(function* (
	dependencies: NonNullable<AuthoredPluginManifest["dependencies"]>,
) {
	const { resolve } = yield* PluginDependencySources;
	let staged: PluginLintInput["dependencies"] = { files: {}, paths: {} };
	let totalBytes = 0;
	const resolvePackage = Effect.fnUntraced(function* (reference: PluginPackageReference) {
		const source = yield* resolve(reference);
		if (source === undefined) {
			return {
				code: "dependency-unavailable",
				problem: "is not an active plugin available to this build",
			};
		}
		const catalog = yield* Effect.result(sourceCatalog(source.files));
		const invalidCatalog = {
			code: "dependency-catalog-invalid",
			problem: "has an invalid message catalog",
		};
		if (Result.isFailure(catalog)) {
			return invalidCatalog;
		}
		const dependency: StagedDependency = {
			catalog: catalog.success,
			files: Object.fromEntries(
				Object.entries(source.files).filter(([path]) => isStagedDependencySource(path)),
			),
			exports: Object.fromEntries(
				Object.entries(source.exports).map(([name, { kind, entry }]) => [name, { kind, entry }]),
			),
		};
		const stagedPackage = stageDependencySources(
			Object.fromEntries(
				Object.entries(dependencies).flatMap(([alias, candidate]) =>
					dependencyKey(candidate) === dependencyKey(reference)
						? [[alias, { ...dependency, reference }]]
						: [],
				),
			),
		);
		if (Result.isFailure(stagedPackage)) {
			return invalidCatalog;
		}
		const bytes = Object.values(stagedPackage.success.bytes).reduce(
			(total, packageBytes) => total + packageBytes,
			0,
		);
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
		staged = {
			files: { ...staged.files, ...stagedPackage.success.files },
			paths: { ...staged.paths, ...stagedPackage.success.paths },
		};
		return dependency;
	});
	const packages = new Map<string, Effect.Success<ReturnType<typeof resolvePackage>>>();
	const problems: PluginDiagnostic[] = [];
	const sources: Record<string, StagedDependency> = {};
	for (const [alias, reference] of Object.entries(dependencies)) {
		const key = dependencyKey(reference);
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
			sources[alias] = resolved;
		}
	}
	if (problems.length > 0) {
		return yield* pluginBuildFailure(problems);
	}
	return { staged, sources };
});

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
 * manifest from `manifest/plugin.ts` and the script definitions, lints the sources, and runs the
 * checks that need the whole build. The manifest records `ryotRelease`. Failures carry bounded
 * diagnostics; `warnings` are the diagnostics of a successful build.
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
	const dependencies = declared.dependencies ?? {};
	const resolvedDependencies =
		declared.client === undefined || Object.keys(dependencies).length === 0
			? { sources: {}, staged: { files: {}, paths: {} } }
			: yield* resolveDependencySources(dependencies);
	const compiledClient =
		declared.client === undefined
			? undefined
			: yield* (yield* PluginClientCompiler).compile({
					catalog: messages.source,
					pluginDependencies: dependencies,
					packageId: declared.metadata.packageId,
					dependencySources: resolvedDependencies.sources,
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
		dependencies: resolvedDependencies.staged,
		sources: yield* sourceTexts(
			tree,
			compilerSources(tree, LINTED_SOURCE_ROOTS).filter((path) => TYPESCRIPT_SOURCE.test(path)),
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
