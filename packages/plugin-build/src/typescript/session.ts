import { Cause, Context, Effect, Equal, Exit, Layer, Option, Schema, Semaphore } from "effect";
import type * as ts from "typescript/ast";
import {
	API,
	type Checker,
	type Diagnostic,
	DiagnosticCategory,
	type Program,
	type Snapshot,
} from "typescript/async";
import { createFileSystemLayer, type FileSystemCallbacks, serverFS } from "typescript/fs";

export const TypeScriptCompilerDiagnostic = Schema.Struct({
	code: Schema.String,
	file: Schema.String,
	line: Schema.Finite,
	column: Schema.Finite,
	message: Schema.String,
	length: Schema.optional(Schema.Finite),
	severity: Schema.Literals(["error", "warning", "info"]),
});

export type TypeScriptCompilerDiagnostic = Schema.Schema.Type<typeof TypeScriptCompilerDiagnostic>;

export type TypeScriptProjectConfiguration = {
	readonly compilerOptions: Readonly<Record<string, unknown>>;
};

export type TypeScriptProjectOptions = {
	readonly projectKind: string;
	readonly virtualRoot: string;
	readonly tsserverPath: string;
	readonly entries: ReadonlyArray<string>;
	readonly files: TypeScriptProjectSources;
	readonly hostRoots?: ReadonlyArray<string>;
	readonly referenceFiles?: TypeScriptProjectSources;
	readonly configuration: TypeScriptProjectConfiguration;
};

type TypeScriptProjectSources = Readonly<Record<string, string>>;

export class TypeScriptProjectError extends Schema.TaggedError<
	TypeScriptProjectError,
	{ readonly brand: unique symbol }
>()("TypeScriptProjectError", { message: Schema.String }) {}

export const typeScriptRequest = <A>(request: () => Promise<A>) =>
	Effect.tryPromise({
		try: request,
		catch: (cause) =>
			new TypeScriptProjectError({
				message: `TypeScript request failed: ${cause instanceof Error ? cause.message : String(cause)}`,
			}),
	});

const diagnosticSeverity = (category: DiagnosticCategory) => {
	if (category === DiagnosticCategory.Warning) {
		return "warning" as const;
	}
	if (category === DiagnosticCategory.Message || category === DiagnosticCategory.Suggestion) {
		return "info" as const;
	}
	return "error" as const;
};

const diagnosticMessage = (diagnostic: Diagnostic): string =>
	[diagnostic.text, ...(diagnostic.messageChain ?? []).map(diagnosticMessage)].join("\n");

const normalizeDiagnostic = (
	diagnostic: Diagnostic,
	file: string,
	sourceFile: undefined | ts.SourceFile,
): TypeScriptCompilerDiagnostic => {
	const location = sourceFile?.getLineAndCharacterOfPosition(Math.max(0, diagnostic.pos));
	return {
		file,
		code: `TS${diagnostic.code}`,
		line: (location?.line ?? 0) + 1,
		column: (location?.character ?? 0) + 1,
		message: diagnosticMessage(diagnostic),
		severity: diagnosticSeverity(diagnostic.category),
		...(diagnostic.end > diagnostic.pos ? { length: diagnostic.end - diagnostic.pos } : {}),
	};
};

export type TypeScriptProjectDiagnostics = {
	readonly project: readonly TypeScriptCompilerDiagnostic[];
	readonly environment: readonly TypeScriptCompilerDiagnostic[];
};

export const typeScriptProjectErrors = (
	diagnostics: TypeScriptProjectDiagnostics,
	environmentFailure: TypeScriptCompilerDiagnostic,
): readonly TypeScriptCompilerDiagnostic[] => {
	const errors = (list: readonly TypeScriptCompilerDiagnostic[]) =>
		list.filter(({ severity }) => severity === "error");
	const environment = errors(diagnostics.environment);
	return environment.length > 0
		? [environmentFailure, ...environment]
		: errors(diagnostics.project);
};

export const resolveTypeScriptCompilerPath = (from: string) => {
	const typescriptPackage = Bun.resolveSync("typescript/package.json", from);
	const typescriptDirectory = typescriptPackage.slice(0, typescriptPackage.lastIndexOf("/"));
	const nativePackage = `@typescript/typescript-${process.platform}-${process.arch}`;
	const nativePackageJson = Bun.resolveSync(`${nativePackage}/package.json`, typescriptDirectory);
	const nativeDirectory = nativePackageJson.slice(0, nativePackageJson.lastIndexOf("/"));
	return `${nativeDirectory}/lib/tsc${process.platform === "win32" ? ".exe" : ""}`;
};

export type TypeScriptProjectAccess = {
	readonly checker: Checker;
	readonly program: Program;
	readonly sourceFiles: readonly ts.SourceFile[];
	readonly diagnostics: TypeScriptProjectDiagnostics;
	readonly entrySourceFiles: Readonly<Record<string, ts.SourceFile>>;
};

type TypeScriptSessionShape = {
	readonly check: <A, E, R>(
		options: TypeScriptProjectOptions,
		use: (project: TypeScriptProjectAccess) => Effect.Effect<A, E, R>,
	) => Effect.Effect<A, E | TypeScriptProjectError, R>;
};

type SessionState = {
	readonly api: API;
	readonly snapshot: Snapshot;
	readonly configFile: string;
	readonly tsserverPath: string;
	readonly files: ReadonlyMap<string, string>;
	readonly hostRoots: undefined | ReadonlyArray<string>;
};

const virtualFileSystem = (
	previous: ReadonlyMap<string, string>,
	next: ReadonlyMap<string, string>,
) =>
	createFileSystemLayer(
		[...next].filter(([path, contents]) => previous.get(path) !== contents),
		{ removedPaths: [...previous.keys()].filter((path) => !next.has(path)) },
	);

const isUnderRoot = (root: string, path: string) => path === root || path.startsWith(`${root}/`);

const resolveHostFile = (path: string) => {
	try {
		return Bun.resolveSync(path, "/");
	} catch {
		return undefined;
	}
};

const projectFiles = (options: TypeScriptProjectOptions) => {
	const virtualPath = (path: string) => `${options.virtualRoot}/${path}`;
	return new Map([
		...Object.entries({ ...options.referenceFiles, ...options.files }).map(
			([path, source]) => [virtualPath(path), source] as const,
		),
		[
			`${options.virtualRoot}/tsconfig.json`,
			JSON.stringify({ files: options.entries.map(virtualPath), ...options.configuration }),
		],
	]);
};

const collectDiagnostics = (
	options: TypeScriptProjectOptions,
	program: Program,
	files: readonly ts.SourceFile[],
	checkDependencies: boolean,
) =>
	Effect.gen(function* () {
		const projectDiagnostics = yield* Effect.all(
			[
				typeScriptRequest(() => program.getProgramDiagnostics()),
				typeScriptRequest(() => program.getConfigFileParsingDiagnostics()),
				...(checkDependencies
					? [
							typeScriptRequest(() => program.getGlobalDiagnostics()),
							typeScriptRequest(() => program.getSemanticDiagnostics()),
						]
					: []),
			],
			{ concurrency: "unbounded" },
		);
		const fileDiagnostics = yield* Effect.forEach(files, (file) =>
			Effect.all(
				[
					typeScriptRequest(() => program.getBindDiagnostics(file.fileName)),
					typeScriptRequest(() => program.getSyntacticDiagnostics(file.fileName)),
					...(checkDependencies
						? []
						: [typeScriptRequest(() => program.getSemanticDiagnostics(file.fileName))]),
				],
				{ concurrency: "unbounded" },
			),
		);

		const referencePaths = new Set(
			Object.keys(options.referenceFiles ?? {}).map((path) => `${options.virtualRoot}/${path}`),
		);
		const diagnostics = [...projectDiagnostics.flat(), ...fileDiagnostics.flat(2)].filter(
			({ fileName }) => !(fileName && referencePaths.has(fileName)),
		);
		const loadedFileNames = new Set(files.map(({ fileName }) => fileName));
		const dependencyFiles = yield* Effect.forEach(
			new Set(
				diagnostics.flatMap(({ fileName }) =>
					fileName && !loadedFileNames.has(fileName) ? [fileName] : [],
				),
			),
			(fileName) => typeScriptRequest(() => program.getSourceFile(fileName)),
		);
		const sourceFilesByName = new Map(
			[...files, ...dependencyFiles.filter((file) => file !== undefined)].map((file) => [
				file.fileName,
				file,
			]),
		);
		const project: TypeScriptCompilerDiagnostic[] = [];
		const environment: TypeScriptCompilerDiagnostic[] = [];
		for (const diagnostic of diagnostics) {
			const { fileName } = diagnostic;
			const sourceFile = fileName ? sourceFilesByName.get(fileName) : undefined;
			if (fileName && isUnderRoot(options.virtualRoot, fileName)) {
				project.push(
					normalizeDiagnostic(
						diagnostic,
						fileName.slice(options.virtualRoot.length + 1),
						sourceFile,
					),
				);
			} else {
				environment.push(normalizeDiagnostic(diagnostic, fileName ?? "tsconfig.json", sourceFile));
			}
		}
		return { project, environment } satisfies TypeScriptProjectDiagnostics;
	});

const inspect = <A, E, R>(
	options: TypeScriptProjectOptions,
	checkDependencies: boolean,
	snapshot: Snapshot,
	configFile: string,
	use: (project: TypeScriptProjectAccess) => Effect.Effect<A, E, R>,
) =>
	Effect.gen(function* () {
		const project = snapshot.getConfiguredProject(configFile);
		if (!project) {
			return yield* new TypeScriptProjectError({
				message: `TypeScript did not create the ${options.projectKind} project`,
			});
		}
		const program = project.program;
		const loadedSourceFiles = yield* Effect.forEach(Object.keys(options.files), (path) =>
			typeScriptRequest(() => program.getSourceFile(`${options.virtualRoot}/${path}`)),
		);
		const files = loadedSourceFiles.filter((file) => file !== undefined);
		const entrySourceFiles = Object.fromEntries(
			options.entries.flatMap((entry) => {
				const file = files.find(
					(sourceFile) => sourceFile.fileName === `${options.virtualRoot}/${entry}`,
				);
				return file ? [[entry, file]] : [];
			}),
		);
		if (Object.keys(entrySourceFiles).length !== options.entries.length) {
			return yield* new TypeScriptProjectError({
				message: `TypeScript did not load every ${options.projectKind} entry file`,
			});
		}
		return yield* use({
			program,
			entrySourceFiles,
			sourceFiles: files,
			checker: project.checker,
			diagnostics: yield* collectDiagnostics(options, program, files, checkDependencies),
		});
	});

const makeTypeScriptSession = (checkDependencies: boolean) =>
	Effect.gen(function* () {
		const lock = yield* Semaphore.make(1);
		let state: undefined | SessionState;
		let virtualRoot: string | undefined;
		let hostRoots: undefined | ReadonlyArray<string>;
		const isUnderHostRoot = (path: string) =>
			hostRoots === undefined || hostRoots.some((root) => isUnderRoot(root, path));
		// The snapshot's layer answers for virtual files, so a virtual path here is a missing one.
		const isHostPath = (path: string) =>
			(virtualRoot === undefined || !isUnderRoot(virtualRoot, path)) &&
			!path.split("/").includes("..") &&
			isUnderHostRoot(path);
		// A link under an allowed root can lead to a file outside all of them.
		const isHostFile = (path: string) => {
			if (!isHostPath(path)) {
				return false;
			}
			if (hostRoots === undefined) {
				return true;
			}
			const target = resolveHostFile(path);
			return target !== undefined && isUnderHostRoot(target);
		};
		const noEntries = { files: [], directories: [], symlinks: undefined };
		// `useOS` reads the real file system, so only an allowed path may return it.
		const fs = {
			stat: serverFS.fakeStat,
			writeFile: serverFS.noop,
			removeFile: serverFS.noop,
			fileExists: (path) => (isHostFile(path) ? serverFS.useOS : false),
			readFile: (path) => (isHostFile(path) ? serverFS.useOS : undefined),
			directoryExists: (path) => (isHostPath(path) ? serverFS.useOS : false),
			realpath: (path) => (isHostPath(path) ? serverFS.useOS : serverFS.identity),
			getAccessibleEntries: (path) => (isHostPath(path) ? serverFS.useOS : noEntries),
		} satisfies FileSystemCallbacks;
		const close = Effect.suspend(() => {
			const current = state;
			state = undefined;
			return current === undefined ? Effect.void : Effect.promise(() => current.api.close());
		});
		yield* Effect.addFinalizer(() => close);

		const check = <A, E, R>(
			options: TypeScriptProjectOptions,
			use: (project: TypeScriptProjectAccess) => Effect.Effect<A, E, R>,
		) =>
			Effect.gen(function* () {
				const configFile = `${options.virtualRoot}/tsconfig.json`;
				const files = projectFiles(options);
				// A server keeps the host files it has read, so it must not outlive its host roots.
				if (
					state !== undefined &&
					(state.tsserverPath !== options.tsserverPath ||
						!Equal.equals(state.hostRoots, options.hostRoots))
				) {
					yield* close;
				}
				const previous = state;
				const api =
					previous?.api ??
					(yield* Effect.try({
						try: () => new API({ fs, cwd: "/", tsserverPath: options.tsserverPath }),
						catch: (cause) =>
							new TypeScriptProjectError({
								message: `TypeScript could not start: ${cause instanceof Error ? cause.message : String(cause)}`,
							}),
					}));
				virtualRoot = options.virtualRoot;
				hostRoots = options.hostRoots;
				const snapshot = yield* typeScriptRequest(() =>
					previous === undefined
						? api.createSnapshot({
								openProjects: [configFile],
								fileSystem: virtualFileSystem(new Map(), files),
							})
						: previous.snapshot.update({
								fileSystem: virtualFileSystem(previous.files, files),
								...(previous.configFile === configFile
									? { ensurePrograms: true }
									: { openProjects: [configFile], closeProjects: [previous.configFile] }),
							}),
				);
				// An update without changes returns the snapshot it was derived from.
				if (previous !== undefined && previous.snapshot !== snapshot) {
					yield* Effect.promise(() => previous.snapshot.dispose());
				}
				state = {
					api,
					files,
					snapshot,
					configFile,
					hostRoots: options.hostRoots,
					tsserverPath: options.tsserverPath,
				};
				return yield* inspect(options, checkDependencies, snapshot, configFile, use);
			}).pipe(
				// A failed or interrupted server request leaves the server's state unknown, so the next
				// check starts a fresh server; failures of the caller's own checks keep the session.
				Effect.onExit((exit) =>
					Exit.isFailure(exit) &&
					(Cause.hasDies(exit.cause) ||
						Cause.hasInterrupts(exit.cause) ||
						Option.exists(
							Cause.findErrorOption(exit.cause),
							(error) => error instanceof TypeScriptProjectError,
						))
						? close
						: Effect.void,
				),
				lock.withPermits(1),
			);

		return { check } satisfies TypeScriptSessionShape;
	});

export class TypeScriptSession extends Context.Service<TypeScriptSession, TypeScriptSessionShape>()(
	"@ryot-io/plugin-build/typescript/session/TypeScriptSession",
) {
	static readonly layer = Layer.effect(this, makeTypeScriptSession(false));
	static readonly environmentLayer = Layer.effect(this, makeTypeScriptSession(true));
}

export const withTypeScriptProject = <A, E, R>(
	options: TypeScriptProjectOptions,
	use: (project: TypeScriptProjectAccess) => Effect.Effect<A, E, R>,
) =>
	Effect.gen(function* () {
		const session = yield* TypeScriptSession;
		return yield* session.check(options, use);
	});

export const createTypeScriptProject = (options: TypeScriptProjectOptions) =>
	withTypeScriptProject(options, ({ diagnostics, sourceFiles, entrySourceFiles }) =>
		Effect.succeed({ diagnostics, sourceFiles, entrySourceFiles }),
	);
