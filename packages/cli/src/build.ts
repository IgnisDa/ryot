import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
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
import { compilePluginPackage } from "@ryot-io/plugin-build/backend/plugin-manifest";
import { buildPreparedPluginSource, preparePluginSource } from "@ryot-io/plugin-build/build";
import { compileClientPluginModule } from "@ryot-io/plugin-build/client/module";
import {
	buildError,
	compilerPluginDiagnostics,
	pluginBuildFailure,
} from "@ryot-io/plugin-build/diagnostics";
import { bunPluginSourceLinter } from "@ryot-io/plugin-build/lint";
import {
	PluginBackendCompiler,
	PluginClientCompiler,
	PluginDeclarer,
	PluginDependencySources,
} from "@ryot-io/plugin-build/ports";
import { compilerPlatformLayer } from "@ryot-io/plugin-build/vite/platform";
import { pluginClientFileExtension } from "@ryot-io/plugin-client-contract";
import { CATALOG_MESSAGES_DIRECTORY } from "@ryot-io/plugin-kit/messages-module";
import { type Context, Effect, FileSystem, Layer, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { backendCompilationFailure, bunPluginDeclarer } from "./declare";
import { makeDependencyResolver } from "./dependencies";
import { BuildError, buildFailureError, formatDiagnostics } from "./diagnostics";
import { writePluginMessages } from "./messages";
import { collectPluginSourceTree } from "./source";

type SourceFile = { readonly path: string; readonly contents: Uint8Array };

type BuildOptions = {
	readonly cwd: string;
	readonly cache: boolean;
	readonly output: string | undefined;
};

const isWithin = (path: Path.Path, root: string, candidate: string) => {
	const relative = path.relative(root, candidate);
	return (
		relative === "" ||
		(relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
	);
};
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

/** A dependency's client exports and source tree, from the package `resolver` installs for it. */
const nodeModulesDependencySources = (
	cwd: string,
	resolver: ReturnType<typeof makeDependencyResolver>,
	services: Context.Context<Effect.Services<ReturnType<typeof resolver.resolve>>>,
) =>
	PluginDependencySources.of({
		resolve: (reference) =>
			Effect.gen(function* () {
				const dependency = yield* resolver.resolve(cwd, reference);
				return {
					files: dependency.tree,
					catalog: dependency.catalog,
					exports: dependency.manifest.client?.exports ?? {},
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
	dependencies: Effect.Success<ReturnType<ReturnType<typeof makeDependencyResolver>["closure"]>>,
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
			manifest: {
				...dependency.manifest,
				scripts: dependency.scripts,
				ryotRelease: manifest.ryotRelease,
			},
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
					Effect.mapError(backendCompilationFailure),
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
	const tree = yield* collectPluginSourceTree(cwd);
	const prepared = yield* preparePluginSource(tree).pipe(
		Effect.catchTag("PluginBuildFailure", (failure) =>
			Effect.fail(buildFailureError("Plugin build failed", failure)),
		),
	);
	yield* writePluginMessages(cwd, prepared.messages.module);
	const ryotRelease = yield* readCliRelease();
	const resolver = makeDependencyResolver();
	const services = yield* Effect.context<Effect.Services<ReturnType<typeof resolver.resolve>>>();
	const { warnings, ...built } = yield* buildPreparedPluginSource(prepared, ryotRelease).pipe(
		Effect.provideService(PluginDeclarer, bunPluginDeclarer),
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
	bunPluginSourceLinter(),
).pipe(Layer.provideMerge(compilerPlatformLayer));
