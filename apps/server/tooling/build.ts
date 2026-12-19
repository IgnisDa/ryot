#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { buildVersion } from "@ryot-io/development/version";
import { compilerPlatformLayer } from "@ryot-io/plugin-build/vite/platform";
import { Effect, Layer, Schema } from "effect";

import { buildSandboxSmokeFixtures } from "./build-sandbox-smoke-fixtures";

const serverRoot = Bun.fileURLToPath(new URL("..", import.meta.url));

const encodeStringLiteral = Schema.encodeEffect(Schema.fromJsonString(Schema.String));

const build = Effect.gen(function* () {
	yield* buildSandboxSmokeFixtures;
	const version = yield* encodeStringLiteral(buildVersion);
	yield* Effect.promise(() =>
		Bun.build({
			target: "bun",
			splitting: true,
			sourcemap: "linked",
			jsx: { development: false },
			outdir: `${serverRoot}/dist`,
			define: { "process.env.RYOT_VERSION": version },
			naming: { entry: "[name].[ext]", chunk: "[name]-[hash].[ext]" },
			external: ["@ryot-io/plugin-build/client/worker", "@ryot-io/plugin-build/backend/worker"],
			entrypoints: [
				`${serverRoot}/src/main.ts`,
				`${serverRoot}/tooling/plugin-client-compiler-worker.ts`,
				`${serverRoot}/tooling/plugin-backend-compiler-worker.ts`,
				`${serverRoot}/tooling/smoke-compiler-workers.ts`,
				Bun.resolveSync(
					"@ryot-io/kernel-backend/modules/plugins/packages/plugin-validation-worker",
					serverRoot,
				),
			],
		}),
	);
	yield* Effect.promise(() =>
		Bun.build({
			target: "bun",
			sourcemap: "linked",
			outdir: `${serverRoot}/dist`,
			entrypoints: [`${serverRoot}/tooling/prepare-sandbox-runtime.ts`],
		}),
	);
});

BunRuntime.runMain(
	build.pipe(Effect.provide(Layer.merge(BunServices.layer, compilerPlatformLayer))),
);
