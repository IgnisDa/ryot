import {
	AuthoredPluginManifest as AuthoredPluginManifestSchema,
	PluginManifest as PluginManifestSchema,
} from "@ryot-io/contract/modules/plugins/manifest";
import { manifestTextIssues } from "@ryot-io/contract/modules/plugins/manifest-text-issues";
import { duplicateStoredScriptSlug } from "@ryot-io/contract/modules/plugins/provider-inputs";
import type { PluginPackageReference } from "@ryot-io/contract/modules/plugins/references";
import {
	type DefinitionSetPlugin,
	validateDefinitionSet,
} from "@ryot-io/definitions/definition-set";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import {
	catalogErrorCount,
	hasCatalogErrors,
	logCatalogDiagnostics,
} from "@ryot-io/i18n/compiler/validate";
import {
	PluginArchiveError,
	type PluginArchivePackage,
	writePluginArchive,
} from "@ryot-io/plugin-archive";
import type { PluginBackendCompilerDiagnostic } from "@ryot-io/plugin-backend-compiler/diagnostics";
import {
	compiledPluginModules,
	derivePluginSandboxScripts,
} from "@ryot-io/plugin-backend-compiler/plugin-manifest";
import { compileClientPluginModule } from "@ryot-io/plugin-client-compiler";
import {
	clientDeclarationHash,
	isPluginSourceFile,
	type PluginClientArtifact,
	pluginClientFileExtension,
} from "@ryot-io/plugin-client-contract";
import {
	CATALOG_MESSAGES_DIRECTORY,
	CATALOG_MESSAGES_MODULE,
} from "@ryot-io/plugin-kit/messages-module";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { compilerPlatformLayer } from "@ryot-io/vite-compiler/platform";
import {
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
	type AuthoredPluginManifest,
	BuildError,
	declareDefinitions,
	type DeclaredPluginManifest,
	declarePluginPackage,
	decodeManifestModule,
	importModule,
	loadManifest,
	readPackageJson,
} from "./declare";
import { buildPluginMessages, type PluginMessages, PluginMessagesError } from "./messages";

type PluginManifest = Schema.Schema.Type<typeof PluginManifestSchema>;

type SourceFile = { readonly path: string; readonly contents: Uint8Array };

type BuildOptions = { readonly cwd: string; readonly output: string | undefined };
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

const CliPackageJson = Schema.Struct({ version: Schema.String });

/** The Ryot release an archive records is the version of the installed CLI that built it. */
const readCliRelease = Effect.fn("readCliRelease")(function* () {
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

const loadDependencyManifests = Effect.fn("loadDependencyManifests")(function* (
	cwd: string,
	manifest: AuthoredPluginManifest,
) {
	const resolved = new Map<
		string,
		{ readonly manifest: DeclaredPluginManifest; readonly scope: PluginPackageReference["scope"] }
	>();
	const visit = Effect.fnUntraced(function* (
		directory: string,
		importer: AuthoredPluginManifest,
	): Effect.fn.Return<
		void,
		BuildError | PlatformError.PlatformError,
		Path.Path | FileSystem.FileSystem
	> {
		const pending = Object.values(importer.dependencies ?? {}).filter(
			(reference) => !resolved.has(dependencyKey(reference)),
		);
		if (pending.length === 0) {
			return yield* Effect.void;
		}
		const packageJson = yield* readPackageJson(directory);
		const pendingIds = new Set(pending.map(({ packageId }) => packageId));
		const installed = new Map<
			string,
			{ readonly directory: string; readonly manifest: AuthoredPluginManifest }
		>();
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
			if (Option.isNone(location)) {
				continue;
			}
			const entry = (yield* readPackageJson(location.value)).exports?.["."]?.default;
			if (entry === undefined) {
				continue;
			}
			const module = yield* importModule(location.value, entry).pipe(Effect.result);
			if (Result.isFailure(module)) {
				unloadable.push(`${name} (${module.failure.message})`);
				continue;
			}
			const identity = Schema.decodeUnknownOption(ManifestIdentity)(module.success);
			if (Option.isNone(identity) || !pendingIds.has(identity.value.default.metadata.packageId)) {
				continue;
			}
			installed.set(identity.value.default.metadata.packageId, {
				directory: location.value,
				manifest: yield* decodeManifestModule(module.success, ` in ${name}`),
			});
		}
		for (const reference of pending) {
			const dependency = installed.get(reference.packageId);
			if (dependency === undefined) {
				return yield* new BuildError({
					message: `Dependency ${reference.scope} package '${reference.packageId}' is not an installed plugin package${unloadable.length === 0 ? "" : `; unable to load ${unloadable.join(", ")}`}`,
				});
			}
			resolved.set(dependencyKey(reference), {
				scope: reference.scope,
				manifest: yield* declarePluginPackage(dependency.directory, dependency.manifest),
			});
			yield* visit(dependency.directory, dependency.manifest);
		}
		return yield* Effect.void;
	});
	yield* visit(cwd, manifest);
	return [...resolved.values()];
});

const validateDefinitions = Effect.fn("validateDefinitions")(function* (
	manifest: PluginManifest,
	dependencies: ReadonlyArray<{
		readonly manifest: DeclaredPluginManifest;
		readonly scope: PluginPackageReference["scope"];
	}>,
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

const collectSources = Effect.fn("collectSources")(function* (cwd: string) {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	const backendPaths = yield* Stream.fromAsyncIterable(
		new Bun.Glob("backend/**/*").scan({ cwd, onlyFiles: true }),
		(error) => new BuildError({ message: `Unable to discover backend sources: ${String(error)}` }),
	).pipe(
		Stream.filter(isPluginSourceFile),
		Stream.map((sourcePath) => path.normalize(sourcePath)),
		Stream.runCollect,
	);
	const sharedPaths = yield* Stream.fromAsyncIterable(
		new Bun.Glob("shared/**/*").scan({ cwd, onlyFiles: true }),
		(error) => new BuildError({ message: `Unable to discover shared sources: ${String(error)}` }),
	).pipe(
		Stream.filter(isPluginSourceFile),
		Stream.map((sourcePath) => path.normalize(sourcePath)),
		Stream.filter((sourcePath) => sourcePath !== CATALOG_MESSAGES_MODULE),
		Stream.runCollect,
	);
	const clientPaths = yield* Stream.fromAsyncIterable(
		new Bun.Glob("client/**/*").scan({ cwd, onlyFiles: true }),
		(error) => new BuildError({ message: `Unable to discover client sources: ${String(error)}` }),
	).pipe(
		Stream.filter(isPluginSourceFile),
		Stream.map((sourcePath) => path.normalize(sourcePath)),
		Stream.runCollect,
	);
	const paths = [...backendPaths, ...sharedPaths, ...clientPaths];

	const sources = yield* Effect.forEach(paths, (sourcePath) =>
		fs
			.readFile(path.join(cwd, sourcePath))
			.pipe(Effect.map((contents) => ({ contents, path: sourcePath }))),
	);
	return sources.sort((left, right) => compareCodeUnits(left.path, right.path));
});

const backendDecoder = new TextDecoder("utf-8", { fatal: true });

const formatDiagnostic = (diagnostic: PluginBackendCompilerDiagnostic) =>
	`  ${diagnostic.file}:${diagnostic.line}:${diagnostic.column} ${diagnostic.severity} ${diagnostic.code}: ${diagnostic.message}`;

const deriveManifestScripts = Effect.fn("deriveManifestScripts")(function* (
	sources: ReadonlyArray<SourceFile>,
	messages: PluginMessages,
) {
	const files = yield* Effect.try({
		catch: (error) =>
			new BuildError({ message: `Backend source is not valid UTF-8: ${String(error)}` }),
		try: () =>
			Object.fromEntries(
				sources
					.filter(
						({ path: sourcePath }) =>
							sourcePath.startsWith("backend/") || sourcePath.startsWith("shared/"),
					)
					.map(({ contents, path: sourcePath }) => [sourcePath, backendDecoder.decode(contents)]),
			),
	});
	const derived = yield* derivePluginSandboxScripts(files, messages.source).pipe(
		Effect.catchTag(
			"PluginBackendCompilerFailure",
			(error) =>
				new BuildError({
					message: [`${error.message}:`, ...error.diagnostics.map(formatDiagnostic)].join("\n"),
				}),
		),
	);
	return {
		scripts: derived.map(({ script }) => script),
		compiledScripts: compiledPluginModules(derived),
	};
});

const compileClientArtifact = Effect.fn("compileClientArtifact")(function* (
	manifest: AuthoredPluginManifest,
	sources: ReadonlyArray<SourceFile>,
	messages: PluginMessages,
) {
	if (manifest.client === undefined) {
		return undefined;
	}
	const files = Object.fromEntries(
		sources
			.filter(
				({ path: sourcePath }) =>
					sourcePath.startsWith("client/") || sourcePath.startsWith("shared/"),
			)
			.map(({ contents, path: sourcePath }) => [sourcePath, contents]),
	);
	return yield* compileClientPluginModule({
		files,
		kind: "plugin",
		catalog: messages.source,
		packageId: manifest.metadata.packageId,
		pluginDependencies: manifest.dependencies ?? {},
		clientDeclarationHash: clientDeclarationHash(manifest.client),
		publicExports: Object.fromEntries(
			Object.entries(manifest.client.exports ?? {}).map(([name, declaration]) => [
				name,
				{ kind: declaration.kind, entry: declaration.entry },
			]),
		),
	}).pipe(
		Effect.map(({ artifact }) => artifact),
		Effect.catchTag(
			"PluginClientCompilerFailure",
			(error) =>
				new BuildError({
					message: [`${error.message}:`, ...error.diagnostics.map(formatDiagnostic)].join("\n"),
				}),
		),
	);
});

const writeOutput = Effect.fn("writeOutput")(function* (
	output: string,
	manifest: PluginManifest,
	messages: PluginMessages,
	compiledScripts: PluginArchivePackage["compiledScripts"],
	compiledClient: undefined | PluginClientArtifact,
) {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const temporary = path.join(path.dirname(output), `.${path.basename(output)}.tmp`);
	const archive = yield* Effect.try({
		try: () =>
			writePluginArchive({
				manifest,
				compiledScripts,
				catalogs: messages.catalogs,
				...(compiledClient === undefined ? {} : { compiledClient }),
			}),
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

const buildPlugin = Effect.fn("buildPlugin")(function* ({ cwd, output }: BuildOptions) {
	const path = yield* Path.Path;
	const messages = yield* buildPluginMessages(cwd);
	const authored = yield* loadManifest(cwd);
	const sources = yield* collectSources(cwd);
	const { scripts, compiledScripts } = yield* deriveManifestScripts(sources, messages);
	const declared = yield* declareDefinitions(
		cwd,
		authored,
		scripts.map(({ slug, entry }) => ({ slug, entry })),
	);
	const diagnostics = manifestTextIssues({ ...declared, scripts }, messages.source);
	yield* logCatalogDiagnostics(diagnostics);
	if (hasCatalogErrors(diagnostics)) {
		return yield* new PluginMessagesError({
			message: `Plugin messages have ${catalogErrorCount(diagnostics)} errors`,
		});
	}
	const misplacedEntry = Object.values(authored.client?.exports ?? {}).find(
		({ entry }) => !entry.startsWith("client/entries/"),
	);
	if (misplacedEntry !== undefined) {
		return yield* new BuildError({
			message: `Client export entries must live under client/entries/: ${misplacedEntry.entry}`,
		});
	}
	const compiledClient = yield* compileClientArtifact(authored, sources, messages);
	const manifest = yield* Schema.decodeEffect(PluginManifestSchema)({
		...declared,
		scripts,
		ryotRelease: yield* readCliRelease(),
	}).pipe(
		Effect.mapError(
			(error) => new BuildError({ message: `Invalid plugin manifest: ${String(error)}` }),
		),
	);
	const duplicateScript = duplicateStoredScriptSlug(manifest.scripts);
	if (duplicateScript !== undefined) {
		return yield* new BuildError({ message: `Duplicate script slug: ${duplicateScript}` });
	}
	yield* validateDefinitions(manifest, yield* loadDependencyManifests(cwd, authored));
	return yield* writeOutput(
		path.resolve(cwd, output ?? `dist/${manifest.metadata.packageId}.zip`),
		manifest,
		messages,
		compiledScripts,
		compiledClient,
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
	watch,
	output,
	skipInitial,
}: BuildOptions & { readonly watch: boolean; readonly skipInitial: boolean }) {
	const options = { cwd, output };
	if (watch) {
		return yield* watchPlugin(options, skipInitial);
	}
	return yield* buildPlugin(options);
});

export const pluginBuildLayer = Layer.mergeAll(compilerPlatformLayer);
