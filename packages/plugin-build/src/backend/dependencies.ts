import {
	SANDBOX_ASSISTANT_PROGRAM_IMPORT,
	SANDBOX_SDK_IMPORTS,
} from "@ryot-io/plugin-backend-sdk/imports";
import { Effect } from "effect";

import { resolveTypeScriptCompilerPath } from "../typescript/session";
import { pluginBackendCompilerDiagnostic, sandboxCompilationFailure } from "./diagnostics";
import { PLUGIN_MANIFEST_IMPORTS } from "./source";

export const resolveSandboxCompilerDependencies = Effect.try({
	catch: (error) =>
		sandboxCompilationFailure([
			pluginBackendCompilerDiagnostic(
				"RYOT_COMPILER",
				`Sandbox compiler dependencies could not be resolved: ${String(error)}`,
			),
		]),
	try: () => {
		const from = Bun.resolveSync("@ryot-io/plugin-build/backend/worker", import.meta.url);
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
