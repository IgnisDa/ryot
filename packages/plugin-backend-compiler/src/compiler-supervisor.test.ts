import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import {
	makePluginPackageCompilerSupervisor,
	makeSandboxCompilerSupervisor,
} from "./compiler-supervisor";
import { SANDBOX_COMPILER_WARM_UP_SOURCE } from "./compiler-warm-up";
import { pluginPackageCatalog, pluginPackageFiles } from "./plugin-package.test-support";

const workerPath = Bun.fileURLToPath(new URL("./compiler-worker.ts", import.meta.url));

layer(BunServices.layer, { excludeTestServices: true })((test) => {
	test.effect(
		"compiles scripts and reports author type errors from one warm worker",
		() =>
			Effect.gen(function* () {
				const compiler = yield* makeSandboxCompilerSupervisor({ workerPath });

				const compiled = yield* compiler.compile(SANDBOX_COMPILER_WARM_UP_SOURCE);
				expect(compiled.manifest).toMatchObject({
					slug: "compiler-warm-up",
					capabilities: ["invokeCapability"],
				});
				const failure = yield* compiler
					.compile(`${SANDBOX_COMPILER_WARM_UP_SOURCE}\nconst count: number = "one";`)
					.pipe(Effect.flip);
				expect(failure).toMatchObject({
					_tag: "PluginBackendCompilerFailure",
					diagnostics: [objectContaining({ line: 5, code: "TS2322", file: "script.ts" })],
				});
				expect((yield* compiler.compile(SANDBOX_COMPILER_WARM_UP_SOURCE)).javascript).toBe(
					compiled.javascript,
				);
			}).pipe(Effect.scoped),
		testTimeout,
	);

	test.effect(
		"verifies the compiler's SDK and dependency types",
		() =>
			Effect.gen(function* () {
				const compiler = yield* makeSandboxCompilerSupervisor({
					workerPath,
					verifyEnvironment: true,
				});

				const compiled = yield* compiler.compile(SANDBOX_COMPILER_WARM_UP_SOURCE);
				expect(compiled.manifest.slug).toBe("compiler-warm-up");
			}).pipe(Effect.scoped),
		testTimeout,
	);

	test.effect(
		"compiles plugin packages and reports their failures in a package worker",
		() =>
			Effect.gen(function* () {
				const compiler = yield* makePluginPackageCompilerSupervisor({ workerPath });

				const compiled = yield* compiler.compile({
					files: pluginPackageFiles,
					catalog: pluginPackageCatalog,
				});
				expect(compiled.scripts).toEqual<unknown>([
					objectContaining({ slug: "echo", entry: "backend/operations/echo.sandbox.ts" }),
				]);
				expect(compiled.compiledScripts).toEqual<unknown>([
					objectContaining({ entry: "backend/operations/echo.sandbox.ts" }),
				]);
				expect(compiled.manifestModule).toMatchObject({ format: 1, runtimeImports: ["effect"] });
				const failure = yield* compiler
					.compile({
						catalog: pluginPackageCatalog,
						files: {
							...pluginPackageFiles,
							"manifest/plugin.ts": 'export { fetchText } from "@ryot-io/plugin-backend-sdk/http";',
						},
					})
					.pipe(Effect.flip);
				expect(failure).toMatchObject({
					_tag: "PluginBackendCompilerFailure",
					diagnostics: [objectContaining({ code: "RYOT_IMPORT", file: "manifest/plugin.ts" })],
				});
			}).pipe(Effect.scoped),
		testTimeout,
	);
});
