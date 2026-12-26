import {
	isExcludedPluginSourcePath,
	PLUGIN_SOURCE_ROOTS,
	pluginSourcePathIssue,
	type PluginSourceTree,
} from "@ryot-io/plugin-archive/source";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Console, Effect, FileSystem, Path, Stream } from "effect";

import { BuildError } from "./diagnostics";

/** Reads the package at `cwd` into the source tree the build and the server receive. */
export const collectPluginSourceTree = Effect.fn("collectPluginSourceTree")(function* (
	cwd: string,
) {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	const discovered = yield* Stream.fromAsyncIterable(
		new Bun.Glob(`{${PLUGIN_SOURCE_ROOTS.join(",")}}/**/*`).scan({ cwd, onlyFiles: true }),
		(error) => new BuildError({ message: `Unable to discover plugin sources: ${String(error)}` }),
	).pipe(
		Stream.map((sourcePath) => path.normalize(sourcePath)),
		Stream.runCollect,
	);
	const paths: string[] = [];
	for (const sourcePath of [...discovered].sort(compareCodeUnits)) {
		const issue = pluginSourcePathIssue(sourcePath);
		if (issue === null) {
			paths.push(sourcePath);
		} else if (!isExcludedPluginSourcePath(sourcePath)) {
			yield* Console.error(`Warning: ${issue}; leaving it out`);
		}
	}
	const files = yield* Effect.forEach(paths, (sourcePath) =>
		Effect.map(
			fs.readFile(path.join(cwd, sourcePath)),
			(contents) => [sourcePath, contents] as const,
		),
	);
	const tree: PluginSourceTree = Object.fromEntries(files);
	return tree;
});
