#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { buildVersion } from "@ryot-io/contract/modules/system/version";
import { indexSystemPlugin } from "@ryot-io/kernel-backend/modules/plugins/packages/system";
import { compilerPlatformLayer } from "@ryot-io/plugin-build/vite/platform";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { encodeJsonOrDie } from "@ryot-io/ts-utils/json";
import { Effect, FileSystem, Layer, Schema } from "effect";

import { buildSandboxSmokeFixtures } from "./build-sandbox-smoke-fixtures";
import { readShippedPlugins } from "./shipped-plugins";

const serverVersion = buildVersion(process.env["RYOT_VERSION"]);
const serverRoot = Bun.fileURLToPath(new URL("..", import.meta.url));
const production = Bun.argv.includes("--production");
const output = production ? `${serverRoot}/build/production` : `${serverRoot}/dist`;
const debug = `${serverRoot}/build/debug`;
const verification = `${serverRoot}/build/verification`;
const main = `${serverRoot}/src/main.ts`;
const smoke = `${serverRoot}/tooling/smoke-compiler-workers.ts`;

const build = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	for (const directory of production ? [output, debug, verification] : [output]) {
		if (production) {
			yield* fs.remove(directory, { force: true, recursive: true });
		}
		yield* fs.makeDirectory(directory, { recursive: true });
	}
	yield* buildSandboxSmokeFixtures(output);
	const version = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.String))(serverVersion);
	const define: Record<string, string> = {
		"process.env.RYOT_VERSION": version,
		"process.env.RYOT_WORKER_DIRECTORY": '"dist"',
	};
	const sourcemap = production ? "external" : "linked";
	yield* Effect.promise(() =>
		Bun.build({
			define,
			sourcemap,
			target: "bun",
			outdir: output,
			splitting: !production,
			jsx: { development: false },
			naming: { entry: "[name].[ext]", chunk: "[name]-[hash].[ext]" },
			external: ["@ryot-io/plugin-build/client/worker", "@ryot-io/plugin-build/backend/worker"],
			entrypoints: [
				...(production ? [] : [main, smoke]),
				Bun.fileURLToPath(import.meta.resolve("@ryot-io/compiler/client")),
				Bun.fileURLToPath(import.meta.resolve("@ryot-io/compiler/backend")),
				Bun.resolveSync(
					"@ryot-io/kernel-backend/modules/plugins/packages/plugin-validation-worker",
					serverRoot,
				),
			],
		}),
	);
	yield* Effect.promise(() =>
		Bun.build({
			sourcemap,
			target: "bun",
			outdir: output,
			entrypoints: [`${serverRoot}/tooling/prepare-sandbox-runtime.ts`],
		}),
	);
	if (production) {
		const index = yield* Effect.forEach(
			yield* readShippedPlugins,
			Effect.fnUntraced(function* ({ archive, packageId }) {
				const entry = yield* indexSystemPlugin(yield* fs.readFile(archive));
				if (entry.manifest.metadata.packageId !== packageId) {
					return yield* Effect.die(
						new Error("Unexpected shipped package identity for " + packageId),
					);
				}
				return entry;
			}),
		);
		define["RYOT_SHIPPED_PLUGINS"] = yield* encodeJsonOrDie(index);
		const validator = sha256Hex(yield* fs.readFile(`${output}/plugin-validation-worker.js`));
		define["RYOT_DEFINITION_VALIDATOR"] = yield* encodeJsonOrDie(
			[Bun.revision, validator].join("/"),
		);
		for (const file of yield* fs.readDirectory(output)) {
			if (file.endsWith(".map")) {
				yield* fs.rename(`${output}/${file}`, `${debug}/${file}`);
			}
		}
		for (const [entry, name, directory] of [
			[main, "main.aot", output],
			[smoke, "smoke-compiler-workers.aot", verification],
		] as const) {
			const outfile = `${debug}/${name}`;
			yield* Effect.promise(() =>
				Bun.build({
					define,
					target: "bun",
					entrypoints: [entry],
					sourcemap: "external",
					jsx: { development: false },
					compile: { outfile, aot: true, runtime: false, aotAllowCodeFromDisk: true },
				}),
			);
			yield* fs.rename(outfile, `${directory}/${name}`);
		}
	}
});

BunRuntime.runMain(
	build.pipe(Effect.provide(Layer.merge(BunServices.layer, compilerPlatformLayer))),
);
