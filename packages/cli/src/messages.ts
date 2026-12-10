import type { PluginSourceTree } from "@ryot-io/plugin-archive/source";
import { compilePluginCatalogs } from "@ryot-io/plugin-build/catalogs";
import { CATALOG_MESSAGES_MODULE } from "@ryot-io/plugin-kit/messages-module";
import { Effect, FileSystem, Option, Path } from "effect";

import { buildFailureError, formatDiagnostics } from "./declare";
import { collectPluginSourceTree } from "./source";

/**
 * Compiles the plugin's catalogs and writes the typed `catalogMessage` builder module for editors,
 * local tests and the authored modules the build imports. Compilers generate their own copy.
 */
export const writePluginMessages = Effect.fn("writePluginMessages")(function* (
	cwd: string,
	tree: PluginSourceTree,
) {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const messages = yield* compilePluginCatalogs(tree).pipe(
		Effect.catchTag("PluginBuildFailure", (failure) =>
			Effect.fail(buildFailureError("Plugin messages are invalid", failure)),
		),
	);
	const modulePath = path.join(cwd, CATALOG_MESSAGES_MODULE);
	const current = yield* fs.readFileString(modulePath).pipe(Effect.option);
	if (Option.getOrUndefined(current) !== messages.module) {
		yield* fs.writeFileString(modulePath, messages.module);
	}
	return messages;
});

export const buildPluginMessages = Effect.fn("buildPluginMessages")(function* (cwd: string) {
	const messages = yield* writePluginMessages(cwd, yield* collectPluginSourceTree(cwd));
	yield* Effect.forEach(formatDiagnostics(messages.warnings), (line) => Effect.logWarning(line));
});
