#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { PluginTemplateName } from "@ryot-io/contract/modules/plugins/workspaces";
import { PLUGIN_SOURCE_ROOTS, pluginSourcePathIssue } from "@ryot-io/plugin-archive/source";
import { encodeJsonString } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Effect, FileSystem, Path } from "effect";

const readTemplate = Effect.fn("readTemplate")(function* (root: string) {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const paths = [
		...new Bun.Glob(`{${PLUGIN_SOURCE_ROOTS.join(",")}}/**/*`).scanSync({
			cwd: root,
			onlyFiles: true,
		}),
	]
		.filter((sourcePath) => pluginSourcePathIssue(sourcePath) === null)
		.sort(compareCodeUnits);
	const files = yield* Effect.forEach(paths, (sourcePath) =>
		Effect.map(
			fs.readFileString(path.join(root, sourcePath)),
			(source) => `\t\t${encodeJsonString(sourcePath)}: ${encodeJsonString(source)},`,
		),
	);
	return files.join("\n");
});

const program = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const scriptPath = yield* path.fromFileUrl(new URL(import.meta.url));
	const templatesRoot = path.join(
		path.dirname(
			yield* path.fromFileUrl(
				new URL(import.meta.resolve("@ryot-io/plugin-templates/package.json")),
			),
		),
		"templates",
	);
	const templates = yield* Effect.forEach(PluginTemplateName.literals, (name) =>
		Effect.map(
			readTemplate(path.join(templatesRoot, name)),
			(files) => `\t${name}: {\n${files}\n\t},`,
		),
	);
	yield* fs.writeFileString(
		path.resolve(
			path.dirname(scriptPath),
			"../src/modules/plugins/workspaces/templates.generated.ts",
		),
		[
			`import type { PluginTemplateName } from "@ryot-io/contract/modules/plugins/workspaces";`,
			"",
			"export const pluginTemplateSources: Readonly<",
			"\tRecord<PluginTemplateName, Readonly<Record<string, string>>>",
			"> = {",
			...templates,
			"};",
			"",
		].join("\n"),
	);
	yield* Effect.logInfo("Generated plugin templates");
});

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)));
