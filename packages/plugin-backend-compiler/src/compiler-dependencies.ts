import {
	SANDBOX_ASSISTANT_PROGRAM_IMPORT,
	SANDBOX_SDK_IMPORTS,
} from "@ryot-io/plugin-backend-sdk/imports";
import { resolveTypeScriptCompilerPath } from "@ryot-io/typescript-compiler";
import { Effect } from "effect";

import { pluginBackendCompilerDiagnostic, sandboxCompilationFailure } from "./compiler-diagnostics";
import { PLUGIN_MANIFEST_IMPORTS } from "./compiler-source";

export const resolveSandboxCompilerDependencies = Effect.try({
	catch: (error) =>
		sandboxCompilationFailure([
			pluginBackendCompilerDiagnostic(
				"RYOT_COMPILER",
				`Sandbox compiler dependencies could not be resolved: ${String(error)}`,
			),
		]),
	try: () => {
		const from = Bun.resolveSync("@ryot-io/plugin-backend-compiler/worker", import.meta.url);
		const sdkEntries = Object.fromEntries(
			[...SANDBOX_SDK_IMPORTS, SANDBOX_ASSISTANT_PROGRAM_IMPORT, ...PLUGIN_MANIFEST_IMPORTS].map(
				(specifier) => {
					const entry = Bun.resolveSync(specifier, from);
					return [specifier, entry.endsWith(".js") ? entry.replace(/\.js$/, ".d.ts") : entry];
				},
			),
		);
		return { sdkEntries, tsserverPath: resolveTypeScriptCompilerPath(from) };
	},
});
