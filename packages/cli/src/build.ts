import {
	AuthoredPluginManifest as AuthoredPluginManifestSchema,
	PluginEntityFold,
	PluginManifest as PluginManifestSchema,
	PluginOperationPublic,
} from "@ryot-app/contract/modules/plugins/manifest";
import { manifestTextIssues } from "@ryot-app/contract/modules/plugins/manifest-text-issues";
import type { PluginPackageReference } from "@ryot-app/contract/modules/plugins/references";
import {
	type DefinitionSetPlugin,
	validateDefinitionSet,
} from "@ryot-app/definitions/definition-set";
import { kernelDefinitionSource } from "@ryot-app/definitions/kernel-definitions";
import { declareFolds } from "@ryot-app/definitions/plugin-folds";
import {
	catalogErrorCount,
	hasCatalogErrors,
	logCatalogDiagnostics,
} from "@ryot-app/i18n/compiler/validate";
import {
	PluginArchiveError,
	type PluginArchivePackage,
	writePluginArchive,
} from "@ryot-app/plugin-archive";
import type { PluginBackendCompilerDiagnostic } from "@ryot-app/plugin-backend-compiler/diagnostics";
import {
	derivePluginSandboxScripts,
	pluginScriptCompileMismatchIssue,
} from "@ryot-app/plugin-backend-compiler/plugin-manifest";
import { compileClientPluginModule } from "@ryot-app/plugin-client-compiler";
import {
	clientDeclarationHash,
	isPluginSourceFile,
	type PluginClientArtifact,
	pluginClientFileExtension,
} from "@ryot-app/plugin-client-contract";
import {
	CATALOG_MESSAGES_DIRECTORY,
	CATALOG_MESSAGES_MODULE,
} from "@ryot-app/plugin-kit/messages-module";
import { operationJsonSchema } from "@ryot-app/plugin-kit/operations";
import { compilerPlatformLayer } from "@ryot-app/vite-compiler/platform";
import {
	Clock,
	Effect,
	FileSystem,
	Layer,
	Option,
	Path,
	type PlatformError,
	Random,
	Result,
	Schema,
	Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { buildPluginMessages, type PluginMessages, PluginMessagesError } from "./messages";

class BuildError extends Schema.TaggedError<BuildError, { readonly brand: unique symbol }>()(
	"BuildError",
	{ message: Schema.String },
) {}

const PackageDependencies = Schema.optional(Schema.Record(Schema.String, Schema.String));

const PackageJson = Schema.Struct({
	dependencies: PackageDependencies,
	devDependencies: PackageDependencies,
	peerDependencies: PackageDependencies,
	exports: Schema.optional(
		Schema.Struct({
			".": Schema.optional(Schema.Struct({ default: Schema.optional(Schema.String) })),
		}),
	),
});

type PluginManifest = Schema.Schema.Type<typeof PluginManifestSchema>;

type SourceFile = { readonly path: string; readonly contents: Uint8Array };

type BuildOptions = { readonly cwd: string; readonly output: string | undefined };

type AuthoredPluginManifest = Schema.Schema.Type<typeof AuthoredPluginManifestSchema>;

const isWithin = (path: Path.Path, root: string, candidate: string) => {
	const relative = path.relative(root, candidate);
	return (
		relative === "" ||
		(relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
	);
};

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

const importModule = Effect.fn("importModule")(function* (directory: string, entry: string) {
	const path = yield* Path.Path;
	const moduleUrl = yield* path.toFileUrl(path.resolve(directory, entry));
	const cacheBust = yield* Clock.currentTimeMillis;
	const cacheBustNonce = yield* Random.nextInt;
	return yield* Effect.tryPromise({
		catch: (error) => new BuildError({ message: `Unable to load ${entry}: ${String(error)}` }),
		try: (): Promise<unknown> =>
			import(`${moduleUrl.href}?cacheBust=${cacheBust}-${cacheBustNonce}`),
	});
});

const decodeManifestModule = (module: unknown, label: string) =>
	Schema.decodeUnknownEffect(Schema.Struct({ default: AuthoredPluginManifestSchema }))(module).pipe(
		Effect.mapBoth({
			onSuccess: (decoded) => decoded.default,
			onFailure: (error) =>
				new BuildError({ message: `Invalid plugin manifest${label}: ${String(error)}` }),
		}),
	);

const ManifestIdentity = Schema.Struct({
	default: Schema.Struct({
		metadata: Schema.Struct({
			packageId: AuthoredPluginManifestSchema.fields.metadata.fields.packageId,
		}),
	}),
});

const SchemaValue = Schema.declare((value: unknown): value is Schema.Constraint =>
	Schema.isSchema(value),
);

const OperationResult = Schema.declare(
	(value: unknown): value is { readonly fields: { readonly output: Schema.Constraint } } =>
		Schema.isSchema(value) &&
		"fields" in value &&
		typeof value.fields === "object" &&
		value.fields !== null &&
		"output" in value.fields &&
		Schema.isSchema(value.fields.output),
);

const DefinitionModule = Schema.Struct({
	default: Schema.Union([
		Schema.Struct({
			input: SchemaValue,
			output: OperationResult,
			public: Schema.optional(PluginOperationPublic),
			manifest: Schema.Struct({ slug: Schema.String, kind: Schema.Literal("operation") }),
		}),
		Schema.Struct({
			rollups: PluginEntityFold.fields.rollups,
			events: PluginEntityFold.fields.eventSchemaSlugs,
			manifest: Schema.Struct({ slug: Schema.String, kind: Schema.Literal("fold") }),
			subject: Schema.Record(Schema.String, PluginEntityFold.fields.entityProperties),
		}),
		Schema.Struct({
			manifest: Schema.Struct({
				slug: Schema.String,
				kind: Schema.Literals(["workflow", "automation", "provider"]),
			}),
		}),
	]),
});

/**
 * The manifest declarations a plugin's definitions carry: the operations whose definitions declare
 * `public`, and the fold each fold definition declares on its subjects' entity schemas.
 */
const declareDefinitions = Effect.fn("declareDefinitions")(function* (
	directory: string,
	manifest: AuthoredPluginManifest,
	entries: ReadonlyArray<{ readonly entry: string; readonly slug?: string }>,
) {
	const definitions = yield* Effect.forEach(entries, ({ slug, entry }) =>
		importModule(directory, entry).pipe(
			Effect.flatMap(Schema.decodeUnknownEffect(DefinitionModule)),
			Effect.mapError(
				(error) => new BuildError({ message: `Invalid definition in ${entry}: ${String(error)}` }),
			),
			Effect.filterOrFail(
				({ default: definition }) => slug === undefined || definition.manifest.slug === slug,
				({ default: definition }) =>
					new BuildError({
						message: `The definition in ${entry} declares slug ${slug} but runs as ${definition.manifest.slug}`,
					}),
			),
			Effect.map((module) => module.default),
		),
	);
	const operations = yield* Effect.forEach(definitions, (definition) => {
		const declared = "public" in definition ? definition.public : undefined;
		return !("public" in definition) || declared === undefined
			? Effect.succeed([])
			: Effect.try({
					catch: (error) =>
						new BuildError({
							message: `Operation ${definition.manifest.slug} has no JSON schema: ${String(error)}`,
						}),
					try: () => [
						{
							...declared,
							slug: definition.manifest.slug,
							scriptSlug: definition.manifest.slug,
							input: operationJsonSchema(definition.input),
							output: operationJsonSchema(definition.output.fields.output),
						},
					],
				});
	});
	const entitySchemas = yield* Effect.try({
		catch: (error) =>
			new BuildError({ message: error instanceof Error ? error.message : String(error) }),
		try: () =>
			declareFolds(
				manifest.entitySchemas,
				definitions.flatMap((definition) => ("subject" in definition ? [definition] : [])),
			),
	});
	return { ...manifest, entitySchemas, operations: operations.flat() };
});

type DeclaredPluginManifest = Effect.Success<ReturnType<typeof declareDefinitions>>;

const sandboxEntries = (cwd: string) =>
	Stream.fromAsyncIterable(
		new Bun.Glob("backend/**/*.sandbox.ts").scan({ cwd, onlyFiles: true }),
		(error) => new BuildError({ message: `Unable to discover backend sources: ${String(error)}` }),
	).pipe(Stream.runCollect);

const loadManifest = Effect.fn("loadManifest")(function* (cwd: string) {
	const manifestEntry = (yield* readPackageJson(cwd)).exports?.["."]?.default;
	if (manifestEntry === undefined) {
		return yield* new BuildError({ message: 'package.json must define exports["."].default' });
	}
	return yield* decodeManifestModule(yield* importModule(cwd, manifestEntry), "");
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
				manifest: yield* declareDefinitions(
					dependency.directory,
					dependency.manifest,
					(yield* sandboxEntries(dependency.directory)).map((entry) => ({ entry })),
				),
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
			manifest: { ...dependency.manifest, scripts: [] },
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
	return sources.sort((left, right) => left.path.localeCompare(right.path));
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
		Effect.catchTags({
			PluginScriptCompileMismatch: (error) =>
				new BuildError({ message: pluginScriptCompileMismatchIssue(error) }),
			PluginBackendCompilerFailure: (error) =>
				new BuildError({
					message: [`${error.message}:`, ...error.diagnostics.map(formatDiagnostic)].join("\n"),
				}),
		}),
	);
	return {
		scripts: derived.map(({ script }) => script),
		compiledScripts: derived.map(({ script, compiled }) => ({
			entry: script.entry,
			format: compiled.format,
			javascript: compiled.javascript,
		})),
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
		apiVersion: manifest.client.apiVersion,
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
		scripts.flatMap(({ kind, slug, entry }) =>
			kind === "operation" || kind === "fold" ? [{ slug, entry }] : [],
		),
	);
	const diagnostics = manifestTextIssues({ ...declared, scripts }, messages.source);
	yield* logCatalogDiagnostics(diagnostics);
	if (hasCatalogErrors(diagnostics)) {
		return yield* new PluginMessagesError({
			message: `Plugin messages have ${catalogErrorCount(diagnostics)} errors`,
		});
	}
	const compiledClient = yield* compileClientArtifact(authored, sources, messages);
	const manifest = yield* Schema.decodeEffect(PluginManifestSchema)({ ...declared, scripts }).pipe(
		Effect.mapError(
			(error) => new BuildError({ message: `Invalid plugin manifest: ${String(error)}` }),
		),
	);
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
