import {
	AuthoredPluginManifest as AuthoredPluginManifestSchema,
	type PluginManifest,
} from "@ryot-io/contract/modules/plugins/manifest";
import type { PluginPackageReference } from "@ryot-io/contract/modules/plugins/references";
import {
	type DefinitionSetPlugin,
	validateDefinitionSet,
} from "@ryot-io/definitions/definition-set";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import {
	PluginArchiveError,
	type PluginArchiveInput,
	writePluginArchive,
} from "@ryot-io/plugin-archive";
import { PLUGIN_SOURCE_MANIFEST_ENTRY } from "@ryot-io/plugin-archive/source";
import { compilePluginPackage } from "@ryot-io/plugin-build/backend/plugin-manifest";
import { buildPluginSource } from "@ryot-io/plugin-build/build";
import { compileClientPluginModule } from "@ryot-io/plugin-build/client/module";
import type { DeclaredPluginManifest } from "@ryot-io/plugin-build/declarations";
import {
	buildError,
	compilerPluginDiagnostics,
	pluginBuildFailure,
} from "@ryot-io/plugin-build/diagnostics";
import { oxlintPluginSourceLinter } from "@ryot-io/plugin-build/lint";
import {
	PluginBackendCompiler,
	PluginClientCompiler,
	PluginDeclarer,
	PluginDependencySources,
} from "@ryot-io/plugin-build/ports";
import { compilerPlatformLayer } from "@ryot-io/plugin-build/vite/platform";
import { pluginClientFileExtension } from "@ryot-io/plugin-client-contract";
import { CATALOG_MESSAGES_DIRECTORY } from "@ryot-io/plugin-kit/messages-module";
import {
	type Context,
	Effect,
	FileSystem,
	Layer,
	Option,
	Path,
	type PlatformError,
	Result,
	Schema,
	Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
	BuildError,
	buildFailureError,
	bunPluginDeclarer,
	declarePluginPackage,
	formatDiagnostics,
	importModule,
} from "./declare";
import { writePluginMessages } from "./messages";
import { collectPluginSourceTree } from "./source";

type SourceFile = { readonly path: string; readonly contents: Uint8Array };

type BuildOptions = {
	readonly cwd: string;
	readonly cache: boolean;
	readonly output: string | undefined;
};

type DependencyManifest = {
	readonly manifest: DeclaredPluginManifest;
	readonly scope: PluginPackageReference["scope"];
};

const isWithin = (path: Path.Path, root: string, candidate: string) => {
	const relative = path.relative(root, candidate);
	return (
		relative === "" ||
		(relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
	);
};
const ManifestIdentity = Schema.Struct({
	default: Schema.Struct({
		metadata: Schema.Struct({
			packageId: AuthoredPluginManifestSchema.fields.metadata.fields.packageId,
		}),
	}),
});
const findInstalledPackage = Effect.fn("findInstalledPackage")(function* (
	name: string,
	from: string,
) {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	for (let directory = from; ; directory = path.dirname(directory)) {
		const candidate = path.join(directory, "node_modules", name);
		if (yield* fs.exists(path.join(candidate, "package.json"))) {
			return Option.some(yield* fs.realPath(candidate));
		}
		if (path.dirname(directory) === directory) {
			return Option.none<string>();
		}
	}
});

const dependencyKey = ({ scope, packageId }: PluginPackageReference) => `${scope}:${packageId}`;

const PackageDependencies = Schema.optional(Schema.Record(Schema.String, Schema.String));

const PackageJson = Schema.Struct({
	dependencies: PackageDependencies,
	devDependencies: PackageDependencies,
	peerDependencies: PackageDependencies,
});

const readPackageJson = Effect.fn("readPackageJson")(function* (directory: string) {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	const source = yield* fs.readFileString(path.join(directory, "package.json"));
	return yield* Schema.decodeEffect(Schema.fromJsonString(PackageJson))(source).pipe(
		Effect.mapError(
			(error) => new BuildError({ message: `Invalid package.json: ${String(error)}` }),
		),
	);
});

const CliPackageJson = Schema.Struct({ version: Schema.String });

/** The Ryot release an archive records is the version of the installed CLI that built it. */
export const readCliRelease = Effect.fn("readCliRelease")(function* () {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	const source = yield* fs.readFileString(
		yield* path.fromFileUrl(new URL("../package.json", import.meta.url)),
	);
	const { version } = yield* Schema.decodeEffect(Schema.fromJsonString(CliPackageJson))(
		source,
	).pipe(
		Effect.mapError(
			(error) => new BuildError({ message: `Invalid CLI package.json: ${String(error)}` }),
		),
	);
	return version;
});

type InstalledDependency = DependencyManifest & { readonly directory: string };

/**
 * Resolves declared dependencies to installed npm dependencies of their importer whose
 * `manifest/plugin.ts` declares the dependency's package ID, declaring each from its sources once.
 */
const makeDependencyResolver = () => {
	const resolved = new Map<string, InstalledDependency>();
	const declareInstalled = Effect.fnUntraced(function* (
		directory: string,
		pending: ReadonlyArray<PluginPackageReference>,
	) {
		const path = yield* Path.Path;
		const fs = yield* FileSystem.FileSystem;
		const packageJson = yield* readPackageJson(directory);
		const pendingIds = new Set(pending.map(({ packageId }) => packageId));
		const installed = new Map<string, { readonly name: string; readonly directory: string }>();
		const unloadable: string[] = [];
		for (const name of Object.keys({
			...packageJson.peerDependencies,
			...packageJson.devDependencies,
			...packageJson.dependencies,
		})) {
			const location = yield* findInstalledPackage(name, directory).pipe(
				Effect.mapError(
					(error) => new BuildError({ message: `Unable to locate ${name}: ${String(error)}` }),
				),
			);
			if (
				Option.isNone(location) ||
				!(yield* fs.exists(path.join(location.value, PLUGIN_SOURCE_MANIFEST_ENTRY)))
			) {
				continue;
			}
			const module = yield* importModule(location.value, PLUGIN_SOURCE_MANIFEST_ENTRY).pipe(
				Effect.result,
			);
			if (Result.isFailure(module)) {
				unloadable.push(`${name} (${module.failure.message})`);
				continue;
			}
			const identity = Schema.decodeUnknownOption(ManifestIdentity)(module.success);
			if (Option.isNone(identity) || !pendingIds.has(identity.value.default.metadata.packageId)) {
				continue;
			}
			installed.set(identity.value.default.metadata.packageId, { name, directory: location.value });
		}
		for (const reference of pending) {
			const dependency = installed.get(reference.packageId);
			if (dependency === undefined) {
				return yield* new BuildError({
					message: `Dependency ${reference.scope} package '${reference.packageId}' is not an installed plugin package${unloadable.length === 0 ? "" : `; unable to load ${unloadable.join(", ")}`}`,
				});
			}
			const declared = yield* declarePluginPackage(dependency.directory).pipe(
				Effect.catchTag("PluginBuildFailure", (failure) =>
					Effect.fail(buildFailureError(`Unable to declare ${dependency.name}`, failure)),
				),
			);
			resolved.set(dependencyKey(reference), {
				manifest: declared,
				scope: reference.scope,
				directory: dependency.directory,
			});
		}
		return yield* Effect.void;
	});

	/** Each of `references` paired with the installed dependency it resolves to from `directory`. */
	const resolve = Effect.fn("resolveDependencies")(function* (
		directory: string,
		references: ReadonlyArray<PluginPackageReference>,
	) {
		const pending = references.filter((reference) => !resolved.has(dependencyKey(reference)));
		if (pending.length > 0) {
			yield* declareInstalled(directory, pending);
		}
		return references.flatMap((reference) => {
			const dependency = resolved.get(dependencyKey(reference));
			return dependency === undefined ? [] : [[reference, dependency] as const];
		});
	});

	/** The declared dependency closure of the package at `cwd`. */
	const closure = Effect.fn("dependencyClosure")(function* (
		cwd: string,
		manifest: Pick<PluginManifest, "dependencies">,
	) {
		const visited = new Map<string, InstalledDependency>();
		const visit = Effect.fnUntraced(function* (
			directory: string,
			importer: Pick<PluginManifest, "dependencies">,
		): Effect.fn.Return<
			void,
			BuildError | PlatformError.PlatformError,
			Path.Path | FileSystem.FileSystem
		> {
			const references = Object.values(importer.dependencies ?? {}).filter(
				(reference) => !visited.has(dependencyKey(reference)),
			);
			for (const [reference, dependency] of yield* resolve(directory, references)) {
				if (!visited.has(dependencyKey(reference))) {
					visited.set(dependencyKey(reference), dependency);
					yield* visit(dependency.directory, dependency.manifest);
				}
			}
		});
		yield* visit(cwd, manifest);
		return [...visited.values()];
	});

	return { resolve, closure };
};

/** A dependency's client exports and source tree, from the package `resolver` installs for it. */
const nodeModulesDependencySources = (
	cwd: string,
	resolver: ReturnType<typeof makeDependencyResolver>,
	services: Context.Context<Path.Path | FileSystem.FileSystem>,
) =>
	PluginDependencySources.of({
		resolve: (reference) =>
			Effect.gen(function* () {
				const [installed] = yield* resolver.resolve(cwd, [reference]);
				if (installed === undefined) {
					return undefined;
				}
				const [, dependency] = installed;
				return {
					exports: dependency.manifest.client?.exports ?? {},
					files: yield* collectPluginSourceTree(dependency.directory),
				};
			}).pipe(
				Effect.mapError((error) =>
					pluginBuildFailure([
						buildError(
							"validate",
							"dependency-unavailable",
							error._tag === "BuildError" ? error.message : String(error),
						),
					]),
				),
				Effect.provide(services),
			),
	});

const validateDefinitions = Effect.fn("validateDefinitions")(function* (
	manifest: PluginManifest,
	dependencies: ReadonlyArray<DependencyManifest>,
) {
	// A plugin that depends on a private package can only be installed privately itself.
	const scope = Object.values(manifest.dependencies ?? {}).some(
		(dependency) => dependency.scope === "user",
	)
		? "user"
		: "system";
	// Definitions stamp plugin IDs as message namespaces, so stand-ins are alphanumeric like real IDs.
	const members: ReadonlyArray<Omit<DefinitionSetPlugin, "id">> = [
		...dependencies.map((dependency) => ({
			scope: dependency.scope,
			manifest: { ...dependency.manifest, scripts: [], ryotRelease: manifest.ryotRelease },
		})),
		{ scope, manifest },
	];
	const plugins = members.map((plugin, index) =>
		Object.assign({}, plugin, { id: `plugin${index}` }),
	);
	yield* Effect.try({
		try: () => validateDefinitionSet(kernelDefinitionSource(), plugins),
		catch: (error) =>
			new BuildError({
				message: `Invalid plugin definitions: ${error instanceof Error ? error.message : String(error)}`,
			}),
	});
});

const backendCompilerLayer = Layer.effect(
	PluginBackendCompiler,
	Effect.gen(function* () {
		const context =
			yield* Effect.context<Effect.Services<ReturnType<typeof compilePluginPackage>>>();
		return PluginBackendCompiler.of({
			compile: ({ files, catalog }) =>
				compilePluginPackage(files, catalog).pipe(
					Effect.catchTag("PluginBackendCompilerFailure", (failure) =>
						Effect.fail(pluginBuildFailure(compilerPluginDiagnostics(failure))),
					),
					Effect.provide(context),
				),
		});
	}),
);

const clientCompilerLayer = Layer.effect(
	PluginClientCompiler,
	Effect.gen(function* () {
		const context =
			yield* Effect.context<Effect.Services<ReturnType<typeof compileClientPluginModule>>>();
		return PluginClientCompiler.of({
			compile: (input) =>
				compileClientPluginModule({ ...input, kind: "plugin" }).pipe(
					Effect.map(({ artifact }) => artifact),
					Effect.catchTag("PluginClientCompilerFailure", (failure) =>
						Effect.fail(pluginBuildFailure(compilerPluginDiagnostics(failure))),
					),
					Effect.provide(context),
				),
		});
	}),
);

const writeOutput = Effect.fn("writeOutput")(function* (output: string, input: PluginArchiveInput) {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const temporary = path.join(path.dirname(output), `.${path.basename(output)}.tmp`);
	const archive = yield* Effect.try({
		try: () => writePluginArchive(input),
		catch: (error) =>
			new BuildError({
				message:
					error instanceof PluginArchiveError
						? `Invalid plugin archive: ${error.reason}`
						: `Unable to create plugin archive: ${String(error)}`,
			}),
	});
	yield* fs.makeDirectory(path.dirname(output), { recursive: true });
	yield* fs.remove(temporary, { force: true, recursive: true });
	yield* Effect.gen(function* () {
		yield* fs.writeFile(temporary, archive);
		yield* fs.rename(temporary, output);
	}).pipe(
		Effect.ensuring(fs.remove(temporary, { force: true, recursive: true }).pipe(Effect.orDie)),
	);
});

/** Builds and validates the package at `cwd`, writing only its generated messages module. */
export const checkPlugin = Effect.fn("checkPlugin")(function* (cwd: string) {
	const path = yield* Path.Path;
	const tree = yield* collectPluginSourceTree(cwd);
	yield* writePluginMessages(cwd, tree);
	const ryotRelease = yield* readCliRelease();
	const resolver = makeDependencyResolver();
	const services = yield* Effect.context<Path.Path | FileSystem.FileSystem>();
	const { warnings, ...built } = yield* buildPluginSource({ tree, ryotRelease }).pipe(
		Effect.provideService(PluginDeclarer, bunPluginDeclarer(cwd, path)),
		Effect.provideService(
			PluginDependencySources,
			nodeModulesDependencySources(cwd, resolver, services),
		),
		Effect.catchTag("PluginBuildFailure", (failure) =>
			Effect.fail(buildFailureError("Plugin build failed", failure)),
		),
	);
	yield* Effect.forEach(formatDiagnostics(warnings), (line) => Effect.logWarning(line));
	yield* validateDefinitions(built.manifest, yield* resolver.closure(cwd, built.manifest));
	return { tree, built, ryotRelease };
});

const buildPlugin = Effect.fn("buildPlugin")(function* ({ cwd, cache, output }: BuildOptions) {
	const path = yield* Path.Path;
	const {
		tree,
		ryotRelease,
		built: { compiledClient, ...built },
	} = yield* checkPlugin(cwd);
	return yield* writeOutput(
		path.resolve(cwd, output ?? `dist/${built.manifest.metadata.packageId}.zip`),
		{
			ryotRelease,
			source: tree,
			...(cache
				? { cache: compiledClient === undefined ? built : { ...built, compiledClient } }
				: {}),
		},
	);
});

const isRelevantAuthoringPath = (
	path: Path.Path,
	cwd: string,
	output: string | undefined,
	filePath: string,
) => {
	const absolutePath = path.resolve(cwd, filePath);
	const rootRelativePath = path.relative(cwd, absolutePath);
	const segments = rootRelativePath.split(path.sep);
	return (
		!segments.includes("node_modules") &&
		!segments.includes("dist") &&
		(output === undefined || !isWithin(path, path.resolve(cwd, output), absolutePath))
	);
};

const collectAuthoringInputs = Effect.fn("collectAuthoringInputs")(function* ({
	cwd,
	output,
}: BuildOptions) {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	const sourcePaths = yield* Stream.fromAsyncIterable(
		new Bun.Glob("**/*").scan({ cwd, onlyFiles: true }),
		(error) =>
			new BuildError({ message: `Unable to discover authoring sources: ${String(error)}` }),
	).pipe(
		Stream.map((filePath) => path.normalize(filePath)),
		Stream.filter((filePath) => isRelevantAuthoringPath(path, cwd, output, filePath)),
		Stream.filter(
			(filePath) =>
				(filePath.endsWith(".ts") && !filePath.endsWith(".generated.ts")) ||
				(filePath.startsWith(`${CATALOG_MESSAGES_DIRECTORY}${path.sep}`) &&
					filePath.endsWith(".json")) ||
				(filePath.startsWith(`client${path.sep}`) &&
					pluginClientFileExtension(filePath) !== undefined),
		),
		Stream.runCollect,
	);
	const files = [...new Set([...sourcePaths, "package.json"])].sort();
	return yield* Effect.forEach(files, (filePath) =>
		fs
			.readFile(path.join(cwd, filePath))
			.pipe(Effect.map((contents) => ({ contents, path: filePath }))),
	);
});

const sameAuthoringInputs = (left: ReadonlyArray<SourceFile>, right: ReadonlyArray<SourceFile>) =>
	left.length === right.length &&
	left.every(({ path, contents }, index) => {
		const next = right[index];
		if (next === undefined) {
			return false;
		}
		return (
			path === next.path &&
			contents.length === next.contents.length &&
			contents.every((byte, byteIndex) => byte === next.contents[byteIndex])
		);
	});

const runBuildChild = Effect.fn("runBuildChild")(function* (options: BuildOptions) {
	const path = yield* Path.Path;
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
	const scriptPath = yield* path.fromFileUrl(new URL("./index.ts", import.meta.url));
	return yield* spawner.exitCode(
		ChildProcess.make(
			process.execPath,
			[
				scriptPath,
				"plugin",
				"build",
				...(options.cache ? ["--cache"] : []),
				...(options.output === undefined ? [] : ["--output", options.output]),
			],
			{ cwd: options.cwd, stdin: "inherit", stderr: "inherit", stdout: "inherit" },
		),
	);
});

const watchPlugin = Effect.fn("watchPlugin")(function* (
	options: BuildOptions,
	skipInitial: boolean,
) {
	let currentInputs = yield* collectAuthoringInputs(options);
	if (!skipInitial) {
		const initialExitCode = yield* runBuildChild(options);
		if (initialExitCode !== 0) {
			return yield* new BuildError({
				message: `Initial build failed with exit code ${initialExitCode}`,
			});
		}
	}

	return yield* Effect.forever(
		Effect.gen(function* () {
			yield* Effect.sleep("250 millis");
			const nextInputs = yield* collectAuthoringInputs(options);
			if (sameAuthoringInputs(nextInputs, currentInputs)) {
				return;
			}

			const rebuild = yield* Effect.result(runBuildChild(options));
			if (rebuild._tag === "Success" && rebuild.success === 0) {
				currentInputs = nextInputs;
				return;
			}
			if (rebuild._tag === "Success") {
				yield* Effect.logError(`Build failed with exit code ${rebuild.success}`);
			} else {
				yield* Effect.logError(`Build failed: ${String(rebuild.failure)}`);
			}
			yield* Effect.sleep("2 seconds");
		}),
	);
});

export const runPluginBuild = Effect.fn("runPluginBuild")(function* ({
	cwd,
	cache,
	watch,
	output,
	skipInitial,
}: BuildOptions & { readonly watch: boolean; readonly skipInitial: boolean }) {
	const options = { cwd, cache, output };
	if (watch) {
		return yield* watchPlugin(options, skipInitial);
	}
	return yield* buildPlugin(options);
});

export const pluginBuildLayer = Layer.mergeAll(
	backendCompilerLayer,
	clientCompilerLayer,
	oxlintPluginSourceLinter(),
).pipe(Layer.provideMerge(compilerPlatformLayer));
