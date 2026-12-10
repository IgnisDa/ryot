import { expect } from "bun:test";

import { BunCrypto } from "@effect/platform-bun";
import { SandboxRunError, TimeoutError } from "@ryot-io/contract/errors";
import { UserId } from "@ryot-io/contract/schema/brands";
import { PluginBuildFailure, PluginBuildUnavailable } from "@ryot-io/plugin-build/diagnostics";
import type { PluginBackendCompilation } from "@ryot-io/plugin-build/ports";
import { stubRuntimeSandboxExecutor } from "@ryot-io/sandbox/host/executor.test-support";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import { SecureRandom } from "effect/crypto";

import { sandboxPluginDeclarer } from "./declaration-runner";

const backend: PluginBackendCompilation = {
	scripts: [],
	compiledScripts: [],
	manifestModule: { runtimeImports: [], javascript: "export default {};" },
};

const declareFailing = (failure: TimeoutError | SandboxRunError) =>
	Effect.gen(function* () {
		const declarer = sandboxPluginDeclarer(
			{
				random: yield* SecureRandom.SecureRandom,
				sandbox: stubRuntimeSandboxExecutor(() => Effect.fail(failure)),
			},
			{ lane: "interactive", owner: UserId.make("owner") },
		);
		return yield* Effect.flip(declarer.declare("manifest/plugin.ts", backend));
	});

layer(BunCrypto.layerSecureRandom)((test) => {
	test.effect("fails the source only for what its module did", () =>
		Effect.gen(function* () {
			expect(
				yield* declareFailing(
					new SandboxRunError({ kind: "script-failure", message: "Heap limit reached" }),
				),
			).toEqual(
				new PluginBuildFailure({
					diagnostics: [
						{
							phase: "declare",
							severity: "error",
							file: "manifest/plugin.ts",
							code: "declaration-failed",
							message: "Unable to declare manifest/plugin.ts: Heap limit reached",
						},
					],
				}),
			);
			for (const failure of [
				new TimeoutError({ message: "Sandbox execution exceeded its time budget" }),
				new SandboxRunError({
					kind: "invalid-input",
					message: "Sandbox invocation exceeds its byte limit",
				}),
				new SandboxRunError({
					kind: "missing-artifact",
					message: "Sandbox compiled module does not match its pinned artifact",
				}),
				new SandboxRunError({ kind: "infrastructure", message: "Sandbox sidecar startup failed" }),
			]) {
				expect(yield* declareFailing(failure)).toEqual(
					new PluginBuildUnavailable({ message: failure.message }),
				);
			}
		}),
	);
});
