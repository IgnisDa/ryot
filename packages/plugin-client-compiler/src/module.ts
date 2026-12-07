import {
	clientArtifactFile,
	clientArtifactMetadata,
	type ClientRuntimeArtifact,
	clientRuntimeArtifactMetadata,
	isPluginClientArtifactContentType,
	type PageClientArtifact,
	pageClientArtifactMetadata,
	type PluginClientArtifact,
	type PluginClientImport,
	pluginExportSpecifier,
} from "@ryot-app/plugin-client-contract";
import { decodeExecutableText } from "@ryot-app/ts-utils/executable-text";
import { sortBy } from "@ryot-app/ts-utils/lodash";
import type { TypeScriptSession } from "@ryot-app/typescript-compiler";
import { inspectJavaScriptReferences } from "@ryot-app/typescript-compiler/javascript-references";
import type { CompilerWorkspaceOptions, ViteBuildService } from "@ryot-app/vite-compiler";
import {
	acquireCompilerWorkspace,
	buildWithVite,
	validateRelativePath,
} from "@ryot-app/vite-compiler";
import tailwindcss from "@tailwindcss/vite";
import { Effect, type FileSystem, Path, Result } from "effect";

import { validateClientPluginPackage } from "./compile";
import {
	isKernelClientModule,
	isNeutralPluginModule,
	isTrustedClientModule,
	PLUGIN_IMPORT,
} from "./dependencies";
import {
	clientPluginCompilationFailure,
	clientPluginCompilerDiagnostic,
	clientPluginEntryFailure,
} from "./diagnostics";
import type { ClientPluginCompilerDiagnostic, PluginClientCompilerFailure } from "./diagnostics";
import { compilerStylesheet } from "./generated-source";
import type { PluginClientCompilerPackageInput } from "./input";
import { CLIENT_PLUGIN_COMPILER_LIMITS } from "./limits";
import { cssOutputReferences } from "./output-references";
import { isCompiledTextSource } from "./planning";
import { isExternalReference, referencePath } from "./reference-path";
import { clientTypeScriptProject } from "./semantic-check";

const OUTPUT_FILE =
	/^(?:module\.(?:js|css)|chunk-[A-Za-z0-9_-]+\.js|asset-[A-Za-z0-9_-]+\.(?:svg|png|jpe?g|gif|webp|avif|ico|woff2|mp3|wasm))$/;

const viteDiagnostic = (diagnostic: {
	readonly code?: string;
	readonly file?: string;
	readonly message: string;
	readonly location?: { readonly line: number; readonly column: number };
}): ClientPluginCompilerDiagnostic => ({
	severity: "error",
	message: diagnostic.message,
	code: diagnostic.code ?? "RYOT_CLIENT_BUNDLE",
	line: Math.max(1, diagnostic.location?.line ?? 1),
	column: Math.max(1, diagnostic.location?.column ?? 1),
	file: diagnostic.file?.replace(/^source\//, "") ?? "client",
});

const moduleSource = (input: PluginClientCompilerPackageInput) => {
	const imports: string[] = [];
	const exports: string[] = [];
	for (const [index, [exportName, declaration]] of sortBy(
		Object.entries(input.publicExports),
		([name]) => name,
	).entries()) {
		const binding = `Export${index}`;
		imports.push(`import ${binding} from ${JSON.stringify(`../source/${declaration.entry}`)};`);
		exports.push(`export { ${binding} as ${JSON.stringify(exportName)} };`);
	}
	return [...imports, 'import "./styles.css";', ...exports, ""].join("\n");
};

const outputReferenceIssue = (
	name: string,
	contents: string,
	contentType: string,
	names: ReadonlySet<string>,
	trustedModules: ReadonlySet<string>,
	pluginDependencies: ReadonlyMap<string, PluginClientImport>,
) => {
	let references: string[];
	if (contentType.startsWith("text/javascript")) {
		const parsed = inspectJavaScriptReferences(contents);
		if (parsed.dynamicExpressions.length > 0) {
			return `Emitted file "${name}" contains a non-literal dynamic import`;
		}
		references = [...parsed.imports, ...parsed.assets];
	} else if (contentType.startsWith("text/css")) {
		references = cssOutputReferences(contents, name).map(({ reference }) => reference);
	} else {
		return null;
	}
	for (const reference of references) {
		if (
			isExternalReference(reference) ||
			trustedModules.has(reference) ||
			pluginDependencies.has(reference)
		) {
			continue;
		}
		const target = referencePath(reference).replace(/^\.\//, "");
		if (target.startsWith("/") || target.includes("..") || !names.has(target)) {
			return `Emitted file "${name}" references missing, external, or escaping path "${reference}"`;
		}
	}
	return null;
};

type PageInput = Extract<PluginClientCompilerPackageInput, { readonly kind: "page" }>;
type PluginInput = Extract<PluginClientCompilerPackageInput, { readonly kind: "plugin" }>;
type KernelInput = Extract<PluginClientCompilerPackageInput, { readonly kind: "kernel" }>;
type Compilation<Output> = Effect.Effect<
	Output,
	PluginClientCompilerFailure,
	Path.Path | ViteBuildService | TypeScriptSession | FileSystem.FileSystem
>;

export function compileClientPluginModule(
	input: PluginInput,
	options?: CompilerWorkspaceOptions,
): Compilation<{ readonly artifact: PluginClientArtifact }>;
export function compileClientPluginModule(
	input: KernelInput,
	options?: CompilerWorkspaceOptions,
): Compilation<{ readonly artifact: ClientRuntimeArtifact }>;
export function compileClientPluginModule(
	input: PageInput,
	options?: CompilerWorkspaceOptions,
): Compilation<{ readonly artifact: PageClientArtifact }>;
export function compileClientPluginModule(
	input: PluginClientCompilerPackageInput,
	options?: CompilerWorkspaceOptions,
): Compilation<{
	readonly artifact: PageClientArtifact | PluginClientArtifact | ClientRuntimeArtifact;
}>;
export function compileClientPluginModule(
	input: PluginClientCompilerPackageInput,
	options?: CompilerWorkspaceOptions,
): Compilation<{
	readonly artifact: PageClientArtifact | PluginClientArtifact | ClientRuntimeArtifact;
}> {
	return Effect.gen(function* () {
		const {
			generated,
			dependencies,
			compiledFiles: sourceEntries,
		} = yield* validateClientPluginPackage(input);
		const reachableSources = sourceEntries
			.filter(([path]) => isCompiledTextSource(path))
			.map(([path]) => path);
		const paths = yield* Path.Path;
		const workspace = yield* acquireCompilerWorkspace({
			parentPath: dependencies.compilerRoot,
			...options,
			sources: [
				...sourceEntries.map(([path, contents]) => ({ path, contents })),
				...Object.entries(generated).map(([path, contents]) => ({ path, contents })),
			],
			generated: (pathsForWorkspace) => [
				{ path: "module.ts", contents: moduleSource(input) },
				{
					path: "styles.css",
					contents: compilerStylesheet(
						paths,
						reachableSources,
						pathsForWorkspace.sourcePath,
						pathsForWorkspace.generatedPath,
						dependencies.clientSdkRoot,
						dependencies.uiSdkRoot,
					),
				},
			],
		}).pipe(
			Effect.mapError((error) =>
				clientPluginEntryFailure("client", "RYOT_CLIENT_COMPILER", error.message),
			),
		);

		const trustedModules = new Set(
			Object.keys(dependencies.typeScriptEntries).filter(
				(specifier) =>
					isTrustedClientModule(specifier) ||
					isNeutralPluginModule(specifier) ||
					isKernelClientModule(specifier),
			),
		);
		const pluginDependencies = new Map<string, PluginClientImport>();
		const bundled = yield* buildWithVite({
			workspace,
			root: workspace.generatedPath,
			typeScriptProject: clientTypeScriptProject,
			config: {
				base: "./",
				mode: "production",
				resolve: { noExternal: true },
				oxc: { jsx: { development: false } },
				envPrefix: "__RYOT_CLIENT_PLUGIN_NO_ENV__",
				define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
				build: {
					minify: true,
					sourcemap: false,
					target: "es2022",
					cssCodeSplit: false,
					assetsInlineLimit: 0,
					modulePreload: false,
					rolldownOptions: {
						preserveEntrySignatures: "strict",
						input: paths.resolve(workspace.generatedPath, "module.ts"),
						external: (specifier: string) =>
							trustedModules.has(specifier) || pluginDependencies.has(specifier),
						output: {
							format: "es",
							entryFileNames: "module.js",
							chunkFileNames: "chunk-[hash].js",
							assetFileNames: ({ names }) =>
								names.some((name) => name.endsWith(".css"))
									? "module.css"
									: "asset-[hash][extname]",
						},
					},
				},
				plugins: [
					{
						enforce: "pre",
						name: "ryot-plugin-dependencies",
						load(id) {
							const prefix = "\0ryot-plugin-export:";
							if (!id.startsWith(prefix)) {
								return null;
							}
							const specifier = id.slice(prefix.length);
							const dependency = pluginDependencies.get(specifier);
							if (!dependency) {
								return this.error(`Public plugin import "${specifier}" is missing`);
							}
							return `export { ${JSON.stringify(dependency.exportName)} as default } from ${JSON.stringify(specifier)};`;
						},
						resolveId(specifier) {
							if (!specifier.startsWith("@ryot-app/plugins/")) {
								return null;
							}
							const match = PLUGIN_IMPORT.exec(specifier);
							const alias = match?.[1];
							const exportName = match?.[2];
							const reference = alias === undefined ? undefined : input.pluginDependencies?.[alias];
							if (reference === undefined || exportName === undefined) {
								return this.error(
									`Public plugin import "${specifier}" is not present in the authorized export map`,
								);
							}
							const id = pluginExportSpecifier(reference, exportName);
							pluginDependencies.set(id, { reference, exportName });
							return `\0ryot-plugin-export:${id}`;
						},
					},
					tailwindcss(),
				],
			},
		}).pipe(
			Effect.mapError((error) => {
				const diagnostics = (error.diagnostics ?? [])
					.filter(({ severity }) => severity === "error")
					.map(viteDiagnostic);
				return clientPluginCompilationFailure(
					diagnostics.length > 0
						? diagnostics
						: [clientPluginCompilerDiagnostic("RYOT_CLIENT_BUNDLE", "client", error.message)],
				);
			}),
		);
		const buildErrors = bundled.diagnostics.filter(({ severity }) => severity === "error");
		if (buildErrors.length > 0) {
			return yield* clientPluginCompilationFailure(buildErrors.map(viteDiagnostic));
		}

		if (bundled.files.length > CLIENT_PLUGIN_COMPILER_LIMITS.artifactFileCount) {
			return yield* clientPluginEntryFailure(
				"client",
				"RYOT_CLIENT_ARTIFACT_FILE",
				"Compiled client module emits too many files",
			);
		}
		const cssFiles = bundled.files.filter(({ contentType }) => contentType.startsWith("text/css"));
		if (cssFiles.length !== 1 || cssFiles[0]?.path !== "module.css") {
			return yield* clientPluginEntryFailure(
				"client",
				"RYOT_CLIENT_ARTIFACT_FILE",
				"Vite did not emit exactly one module.css stylesheet",
			);
		}
		const moduleEntry = bundled.files.find(({ path }) => path === "module.js");
		if (!moduleEntry) {
			return yield* clientPluginEntryFailure(
				"client",
				"RYOT_CLIENT_ARTIFACT_FILE",
				"Vite did not emit module.js",
			);
		}

		for (const file of bundled.files) {
			if (Result.isFailure(validateRelativePath(file.path)) || !OUTPUT_FILE.test(file.path)) {
				return yield* clientPluginEntryFailure(
					"client",
					"RYOT_CLIENT_ARTIFACT_FILE",
					`Vite emitted unsupported module file name "${file.path}"`,
				);
			}
			if (!isPluginClientArtifactContentType(file.contentType)) {
				return yield* clientPluginEntryFailure(
					"client",
					"RYOT_CLIENT_ARTIFACT_FILE",
					`Vite emitted unsupported MIME type "${file.contentType}"`,
				);
			}
			if (
				!file.contentType.startsWith("text/") &&
				file.bytes.byteLength > CLIENT_PLUGIN_COMPILER_LIMITS.assetBytes
			) {
				return yield* clientPluginEntryFailure(
					file.path,
					"RYOT_CLIENT_ASSET_SIZE",
					`Emitted client asset "${file.path}" exceeds ${CLIENT_PLUGIN_COMPILER_LIMITS.assetBytes} bytes`,
				);
			}
		}

		const names = new Set(bundled.files.map(({ path }) => path));
		for (const file of bundled.files) {
			if (file.contentType.startsWith("text/")) {
				const contents = yield* Effect.try({
					try: () => decodeExecutableText(file.bytes),
					catch: () =>
						clientPluginEntryFailure(
							file.path,
							"RYOT_CLIENT_UTF8",
							`Emitted text file "${file.path}" is not valid UTF-8`,
						),
				});
				const issue = yield* Effect.try({
					catch: () =>
						clientPluginEntryFailure(
							file.path,
							"RYOT_CLIENT_ARTIFACT_FILE",
							`Emitted file "${file.path}" could not be parsed`,
						),
					try: () =>
						outputReferenceIssue(
							file.path,
							contents,
							file.contentType,
							names,
							trustedModules,
							pluginDependencies,
						),
				});
				if (issue) {
					return yield* clientPluginEntryFailure("client", "RYOT_CLIENT_ARTIFACT_FILE", issue);
				}
			}
		}

		const files = bundled.files.map(clientArtifactFile);
		const artifactBytes = files.reduce((total, file) => total + file.contents.byteLength, 0);
		if (artifactBytes > CLIENT_PLUGIN_COMPILER_LIMITS.artifactBytes) {
			return yield* clientPluginEntryFailure(
				"client",
				"RYOT_CLIENT_ARTIFACT_SIZE",
				`Compiled client module exceeds ${CLIENT_PLUGIN_COMPILER_LIMITS.artifactBytes} bytes`,
			);
		}
		const sortedFiles = sortBy(files, ({ name }) => name);
		const imports = [...pluginDependencies.values()];
		if (input.kind === "plugin") {
			return {
				artifact: {
					...clientArtifactMetadata(input.packageId, files, {
						imports,
						clientDeclarationHash: input.clientDeclarationHash,
					}),
					files: sortedFiles,
				},
			};
		}
		if (input.kind === "page") {
			return {
				artifact: {
					...pageClientArtifactMetadata(input.name, files, {
						imports,
						pageDeclarationHash: input.pageDeclarationHash,
					}),
					files: sortedFiles,
				},
			};
		}
		return {
			artifact: {
				...clientRuntimeArtifactMetadata(input.name, files, imports),
				files: sortedFiles,
			},
		};
	}).pipe(Effect.scoped);
}
