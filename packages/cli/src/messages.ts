import { compilePluginCatalogs } from "@ryot-io/plugin-build/catalogs";
import { CATALOG_MESSAGES_MODULE } from "@ryot-io/plugin-kit/messages-module";
import { Effect, FileSystem, Option, Path } from "effect";

import { buildFailureError, formatDiagnostics } from "./diagnostics";
import { collectPluginSourceTree } from "./source";

export const writePluginMessages = Effect.fn("writePluginMessages")(function* (
	cwd: string,
	module: string,
) {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const modulePath = path.join(cwd, CATALOG_MESSAGES_MODULE);
	const current = yield* fs.readFileString(modulePath).pipe(Effect.option);
	if (Option.getOrUndefined(current) !== module) {
		yield* fs.writeFileString(modulePath, module);
	}
});

export const buildPluginMessages = Effect.fn("buildPluginMessages")(function* (cwd: string) {
	const messages = yield* compilePluginCatalogs(yield* collectPluginSourceTree(cwd)).pipe(
		Effect.catchTag("PluginBuildFailure", (failure) =>
			Effect.fail(buildFailureError("Plugin messages are invalid", failure)),
		),
	);
	yield* writePluginMessages(cwd, messages.module);
	yield* Effect.forEach(formatDiagnostics(messages.warnings), (line) => Effect.logWarning(line));
});
