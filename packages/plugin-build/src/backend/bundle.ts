import {
	SANDBOX_ASSISTANT_PROGRAM_IMPORT,
	SANDBOX_RUNTIME_EXTERNAL_SPECIFIERS,
	SANDBOX_SDK_IMPORTS,
} from "@ryot-io/plugin-backend-sdk/imports";
import { Effect } from "effect";

import type { ViteCompilerError, ViteDiagnostic } from "../vite/error";
import { buildSandboxEsm, buildSandboxEsmPackage } from "../vite/sandbox";
import type { SandboxEsmBuildResult, SandboxEsmPackageEntry } from "../vite/sandbox";
import type { CompilerWorkspaceOptions } from "../vite/workspace";
import {
	type PluginBackendCompilerDiagnostic,
	type PluginBackendCompilerFailure,
	SANDBOX_SOURCE_FILE,
	sandboxCompilationFailure,
} from "./diagnostics";
import type { SandboxTypeScriptSources } from "./project";
import { PLUGIN_MANIFEST_IMPORTS } from "./source";

const outputFile = "sandbox.mjs";
const externalDependencyImports = new Set<string>(SANDBOX_RUNTIME_EXTERNAL_SPECIFIERS);
const bundledSdkImports = [
	...SANDBOX_SDK_IMPORTS,
	SANDBOX_ASSISTANT_PROGRAM_IMPORT,
	...PLUGIN_MANIFEST_IMPORTS,
].filter((specifier) => !externalDependencyImports.has(specifier));

const sandboxDiagnosticMessage = (message: string) =>
	message
		.replace(
			"Sandbox ESM output contains a forbidden runtime helper:",
			"Compiled JavaScript contains a forbidden CommonJS, Bun, or browser helper:",
		)
		.replace(
			"Sandbox ESM output contains a forbidden runtime import:",
			"Compiled JavaScript contains a forbidden runtime import:",
		)
		.replace(
			"Sandbox ESM output contains an unapproved external import:",
			"Compiled JavaScript contains an unknown external import:",
		);

const toBuildDiagnostic = (diagnostic: ViteDiagnostic): PluginBackendCompilerDiagnostic => ({
	severity: diagnostic.severity,
	code: diagnostic.code ?? "RYOT_BUNDLE",
	line: Math.max(1, diagnostic.location?.line ?? 1),
	message: sandboxDiagnosticMessage(diagnostic.message),
	column: Math.max(1, diagnostic.location?.column ?? 1),
	file: (diagnostic.file ?? SANDBOX_SOURCE_FILE).replace(/^source\//, ""),
});

const bundleDiagnostic = (message: string, file = SANDBOX_SOURCE_FILE) => ({
	file,
	line: 1,
	message,
	column: 1,
	code: "RYOT_BUNDLE",
	severity: "error" as const,
});

const exactAlias = (specifier: string) =>
	new RegExp(`^${specifier.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

const sdkAliases = (sdkEntries: Readonly<Record<string, string>>) =>
	bundledSdkImports.map((specifier) => ({
		find: exactAlias(specifier),
		replacement: sdkEntries[specifier] ?? specifier,
	}));

const workspaceFiles = (files: SandboxTypeScriptSources["files"]) =>
	Object.entries(files).map(([path, contents]) => ({ path, contents }));

const bundleFailure = (error: ViteCompilerError) =>
	sandboxCompilationFailure(
		error.diagnostics?.length
			? error.diagnostics.map(toBuildDiagnostic)
			: [
					bundleDiagnostic(
						error.reason === "invalid-output"
							? error.message
							: `JavaScript bundling failed: ${error.message}`,
					),
				],
	);

const compiledJavaScript = (
	build: SandboxEsmBuildResult,
): Effect.Effect<
	Pick<SandboxEsmBuildResult, "javascript" | "runtimeImports">,
	PluginBackendCompilerFailure
> =>
	build.diagnostics.some(({ severity }) => severity === "error")
		? sandboxCompilationFailure(build.diagnostics.map(toBuildDiagnostic))
		: Effect.succeed({ javascript: build.javascript, runtimeImports: build.runtimeImports });

export const bundleUserScript = (
	source: string,
	sdkEntries: Readonly<Record<string, string>>,
	workspaceOptions: CompilerWorkspaceOptions = {},
) =>
	buildSandboxEsm({
		outputFile,
		workspaceOptions,
		entry: SANDBOX_SOURCE_FILE,
		aliases: sdkAliases(sdkEntries),
		approvedExternalSpecifiers: externalDependencyImports,
		sources: workspaceFiles({ [SANDBOX_SOURCE_FILE]: source }),
	}).pipe(Effect.mapError(bundleFailure), Effect.flatMap(compiledJavaScript));

export const bundleSandboxPackage = (
	files: SandboxTypeScriptSources["files"],
	entries: ReadonlyArray<SandboxEsmPackageEntry>,
	sdkEntries: Readonly<Record<string, string>>,
	concurrency: number,
	workspaceOptions: CompilerWorkspaceOptions = {},
	sourceMap = true,
) =>
	buildSandboxEsmPackage({
		entries,
		sourceMap,
		outputFile,
		concurrency,
		workspaceOptions,
		sources: workspaceFiles(files),
		aliases: sdkAliases(sdkEntries),
		approvedExternalSpecifiers: externalDependencyImports,
	}).pipe(
		Effect.mapError(bundleFailure),
		Effect.flatMap((modules) =>
			Effect.forEach(modules, (module) =>
				compiledJavaScript(module).pipe(
					Effect.map((compiled) => Object.assign({ entry: module.entry }, compiled)),
				),
			),
		),
	);
