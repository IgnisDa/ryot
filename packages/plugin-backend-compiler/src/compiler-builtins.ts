import type { PluginProviderOperation } from "@ryot-io/contract/modules/plugins/provider-inputs";
import type { CompiledCatalog } from "@ryot-io/i18n/catalog";
import {
	CATALOG_MESSAGES_MODULE,
	catalogMessagesModule,
} from "@ryot-io/plugin-kit/messages-module";
import { utf8ByteLength } from "@ryot-io/ts-utils/bytes";
import type { CompilerWorkspaceOptions } from "@ryot-io/vite-compiler";
import { Effect, Result } from "effect";

import { bundleSandboxPackage } from "./compiler-bundle";
import { resolveSandboxCompilerDependencies } from "./compiler-dependencies";
import {
	asSandboxCompilationFailure,
	pluginBackendCompilerDiagnostic,
	sandboxCompilationFailure,
} from "./compiler-diagnostics";
import { finalizeCompiledModule } from "./compiler-metadata";
import {
	createTypeScriptSourcesProjectForEntries,
	sandboxSourcePath,
	type SandboxTypeScriptSources,
} from "./compiler-project";
import type { CompiledSandboxModule } from "./compiler-protocol";
import { providerOperationSource } from "./compiler-provider-operations";
import { inspectSandboxModuleImports } from "./compiler-source";
import {
	type InspectedSandboxEntry,
	inspectSandboxEntry,
	type SandboxEntryDeclaration,
	type ValidatedSandboxEntry,
	validateSandboxEntry,
	validateSandboxProjectDiagnostics,
} from "./compiler-validation";
import { SANDBOX_COMPILER_LIMITS } from "./limits";

export type CompiledBuiltInSandboxEntry = {
	readonly entry: string;
	readonly source: string;
	readonly compiled: CompiledSandboxModule;
	readonly operation?: PluginProviderOperation;
};

type BuiltInSandboxEntry = SandboxTypeScriptSources;

type SandboxCompilerDependencies = Effect.Success<typeof resolveSandboxCompilerDependencies>;
type SandboxPackageProject = Effect.Success<
	ReturnType<typeof createTypeScriptSourcesProjectForEntries>
>;

export const compileBuiltInSandboxEntry = (sources: BuiltInSandboxEntry) =>
	sources.files[sources.entry] === undefined
		? sandboxCompilationFailure([
				pluginBackendCompilerDiagnostic(
					"RYOT_BUILTIN_ENTRY",
					`Built-in sandbox entry does not exist: ${sources.entry}`,
				),
			])
		: compileSandboxPackageEntries(sources, [sources.entry]).pipe(
				Effect.flatMap(([compiled, ...others]) =>
					compiled && others.length === 0
						? Effect.succeed(compiled)
						: sandboxCompilationFailure([
								pluginBackendCompilerDiagnostic(
									"RYOT_BUILTIN_ENTRY",
									`Built-in sandbox entry must compile to one module: ${sources.entry}`,
								),
							]),
				),
			);

const fileDiagnostic = (code: string, file: string, message: string) => ({
	...pluginBackendCompilerDiagnostic(code, message),
	file,
});

const generatedSources = (catalog: undefined | CompiledCatalog) => {
	if (catalog === undefined) {
		return Effect.succeed({});
	}
	const module = catalogMessagesModule(catalog);
	return Result.isSuccess(module)
		? Effect.succeed({ [CATALOG_MESSAGES_MODULE]: module.success })
		: sandboxCompilationFailure(
				module.failure.map((issue) =>
					fileDiagnostic("RYOT_PLUGIN_MESSAGES", CATALOG_MESSAGES_MODULE, issue),
				),
			);
};

/** Checks a package's authored sources and adds the message builder generated from `catalog`. */
export const prepareSandboxPackageSources = (
	authored: SandboxTypeScriptSources,
	entries: ReadonlyArray<string>,
	catalog: undefined | CompiledCatalog,
) =>
	Effect.gen(function* () {
		for (const entry of entries) {
			if (authored.files[entry] === undefined) {
				return yield* sandboxCompilationFailure([
					pluginBackendCompilerDiagnostic(
						"RYOT_SANDBOX_ENTRY",
						`Sandbox entry does not exist: ${entry}`,
					),
				]);
			}
		}
		if (Object.hasOwn(authored.files, CATALOG_MESSAGES_MODULE)) {
			return yield* sandboxCompilationFailure([
				fileDiagnostic(
					"RYOT_PLUGIN_SOURCE",
					CATALOG_MESSAGES_MODULE,
					"Source is reserved for the message builder the compiler generates from the catalog",
				),
			]);
		}
		for (const [path, contents] of Object.entries(authored.files)) {
			if (utf8ByteLength(contents) > SANDBOX_COMPILER_LIMITS.sourceBytes) {
				return yield* sandboxCompilationFailure([
					fileDiagnostic(
						"RYOT_SOURCE_SIZE",
						path,
						`Sandbox source exceeds ${SANDBOX_COMPILER_LIMITS.sourceBytes} UTF-8 bytes`,
					),
				]);
			}
		}
		const sources = {
			...authored,
			files: { ...authored.files, ...(yield* generatedSources(catalog)) },
		};
		return { sources, dependencies: yield* resolveSandboxCompilerDependencies };
	});

const createSandboxPackageProject = (
	authored: SandboxTypeScriptSources,
	entries: ReadonlyArray<string>,
	catalog: undefined | CompiledCatalog,
) =>
	Effect.gen(function* () {
		const { sources, dependencies } = yield* prepareSandboxPackageSources(
			authored,
			entries,
			catalog,
		);
		const project = yield* createTypeScriptSourcesProjectForEntries(
			sources,
			entries,
			dependencies.sdkEntries,
			dependencies.tsserverPath,
		).pipe(Effect.mapError(asSandboxCompilationFailure));
		return { project, sources, dependencies };
	});

const inspectSandboxPackageEntries = (
	sources: SandboxTypeScriptSources,
	project: SandboxPackageProject,
) =>
	Effect.forEach(project.entries, (projectEntry) => {
		const source = sources.files[projectEntry.entry];
		if (!source) {
			return sandboxCompilationFailure([
				pluginBackendCompilerDiagnostic(
					"RYOT_SANDBOX_ENTRY",
					`Sandbox entry was not loaded: ${projectEntry.entry}`,
				),
			]);
		}
		return inspectSandboxEntry(projectEntry, source, { allowRelativeImports: true });
	});

const validateSandboxPackageEntries = (
	entries: ReadonlyArray<InspectedSandboxEntry>,
	project: SandboxPackageProject,
	declarations: ReadonlyMap<string, SandboxEntryDeclaration>,
) => {
	const moduleDiagnosticsBySource = new Map(
		project.sourceFiles.map((file) => [
			file,
			inspectSandboxModuleImports(file, sandboxSourcePath(file.fileName)),
		]),
	);
	return Effect.forEach(entries, (inspected) => {
		const declaration = declarations.get(inspected.entry);
		return validateSandboxEntry({
			inspected,
			sourceFiles: project.sourceFiles,
			moduleDiagnostics: project.sourceFiles
				.filter((file) => file !== inspected.sourceFile)
				.flatMap((file) => moduleDiagnosticsBySource.get(file) ?? []),
			...(declaration ? { declaration } : {}),
		});
	});
};

type PackageModule = {
	readonly contents?: string;
	readonly validated: ValidatedSandboxEntry;
	readonly operation?: PluginProviderOperation;
	readonly manifest: ValidatedSandboxEntry["manifest"];
};

const compileValidatedSandboxEntries = (
	sources: SandboxTypeScriptSources,
	entries: ReadonlyArray<ValidatedSandboxEntry>,
	dependencies: SandboxCompilerDependencies,
	workspaceOptions: CompilerWorkspaceOptions,
) =>
	Effect.gen(function* () {
		const modules = entries.flatMap((validated): ReadonlyArray<PackageModule> => {
			const { manifest, sourceFile } = validated;
			const { definition } = validated.inspection;
			return manifest.kind === "provider" && definition
				? manifest.providerOperations.map((operation) => ({
						validated,
						operation,
						manifest: { ...manifest, providerOperations: [operation] },
						contents: providerOperationSource(sourceFile, definition, operation),
					}))
				: [{ manifest, validated }];
		});
		const bundled = yield* bundleSandboxPackage(
			sources.files,
			modules.map(({ contents, validated }) =>
				contents === undefined ? { path: validated.entry } : { contents, path: validated.entry },
			),
			dependencies.sdkEntries,
			SANDBOX_COMPILER_LIMITS.concurrency,
			workspaceOptions,
		);
		return yield* Effect.forEach(modules, ({ manifest, validated, operation }, index) => {
			const output = bundled[index];
			const { entry, source, metadata } = validated;
			if (!output) {
				return sandboxCompilationFailure([
					pluginBackendCompilerDiagnostic(
						"RYOT_BUNDLE",
						`Compiler returned no output for ${entry}`,
					),
				]);
			}
			return finalizeCompiledModule({
				manifest,
				metadata,
				javascript: output.javascript,
				runtimeImports: output.runtimeImports,
			}).pipe(
				Effect.map(
					(compiled) =>
						({
							entry,
							source,
							compiled,
							...(operation ? { operation } : {}),
						}) satisfies CompiledBuiltInSandboxEntry,
				),
			);
		});
	});

export const compileSandboxPackageEntries = (
	authored: SandboxTypeScriptSources,
	entries: ReadonlyArray<string>,
	declarations: ReadonlyMap<string, SandboxEntryDeclaration> = new Map(),
	catalog?: CompiledCatalog,
	workspaceOptions: CompilerWorkspaceOptions = {},
) =>
	Effect.gen(function* () {
		if (entries.length === 0) {
			return [];
		}
		const { project, sources, dependencies } = yield* createSandboxPackageProject(
			authored,
			entries,
			catalog,
		);
		const inspectedEntries = yield* inspectSandboxPackageEntries(sources, project);
		yield* validateSandboxProjectDiagnostics(project);
		const validatedEntries = yield* validateSandboxPackageEntries(
			inspectedEntries,
			project,
			declarations,
		);
		return yield* compileValidatedSandboxEntries(
			sources,
			validatedEntries,
			dependencies,
			workspaceOptions,
		);
	});
