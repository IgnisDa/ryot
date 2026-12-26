import { expect } from "bun:test";

import { objectContaining, stringContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { compilerPlatformLayer } from "../vite/platform";
import { bundleSandboxPackage } from "./bundle";
import { resolveSandboxCompilerDependencies } from "./dependencies";

it.layer(compilerPlatformLayer)("bundleSandboxPackage", (test) => {
	test.effect(
		"audits Bun references from emitted code",
		() =>
			Effect.gen(function* () {
				const dependencies = yield* resolveSandboxCompilerDependencies;
				const failure = yield* Effect.flip(
					bundleSandboxPackage(
						{ "entry.ts": "declare const Bun: { version: string }; export default Bun.version;" },
						[{ path: "entry.ts" }],
						dependencies.sdkEntries,
						1,
					),
				);
				expect(failure.diagnostics).toEqual<unknown>([
					objectContaining({
						code: "RYOT_BUNDLE",
						message: stringContaining("forbidden CommonJS, Bun, or browser helper"),
					}),
				]);
			}),
		testTimeout,
	);
});
