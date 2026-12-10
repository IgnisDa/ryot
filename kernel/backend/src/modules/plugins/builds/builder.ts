import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import type { UserId } from "@ryot-io/contract/schema/brands";
import type { PluginArchivePackage } from "@ryot-io/plugin-archive";
import type { PluginSourceTree } from "@ryot-io/plugin-archive/source";
import { buildPluginSource } from "@ryot-io/plugin-build/build";
import type { PluginBackendCompiler, PluginClientCompiler } from "@ryot-io/plugin-build/ports";
import { PluginDeclarer } from "@ryot-io/plugin-build/ports";
import { SandboxExecutor } from "@ryot-io/sandbox/host/executor";
import { Context, Effect, Layer } from "effect";
import { SecureRandom } from "effect/crypto";

import { PluginBackendCompilerLive } from "./backend-compiler";
import { ClientPluginCompiler, PluginClientCompilerLive } from "./client-compiler";
import { sandboxPluginDeclarer } from "./declaration-runner";

/**
 * Builds plugin source trees on the server: supervised compiler workers compile them and sandbox runs
 * declare them, so no authored code runs in the server process.
 */
export class PluginSourceBuilder extends Context.Service<PluginSourceBuilder>()(
	"@ryot-io/kernel-backend/modules/plugins/builds/builder/PluginSourceBuilder",
	{
		make: Effect.gen(function* () {
			const sandbox = yield* SandboxExecutor;
			const random = yield* SecureRandom.SecureRandom;
			const compilers = yield* Effect.context<PluginClientCompiler | PluginBackendCompiler>();
			const build = Effect.fn("PluginSourceBuilder.build")(function* (input: {
				readonly owner: UserId;
				readonly lane: ExecutionLane;
				readonly ryotRelease: string;
				readonly tree: PluginSourceTree;
			}) {
				const { warnings, compiledClient, ...built } = yield* buildPluginSource(input).pipe(
					Effect.provideService(PluginDeclarer, sandboxPluginDeclarer({ random, sandbox }, input)),
					Effect.provide(compilers),
				);
				// The build records the manifest it produced, as `ryot plugin build` writes it.
				const pluginPackage: PluginArchivePackage = {
					...built,
					recordedManifest: built.manifest,
					...(compiledClient === undefined ? {} : { compiledClient }),
				};
				return { warnings, pluginPackage };
			});
			return { build };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(
			Layer.merge(
				PluginBackendCompilerLive,
				PluginClientCompilerLive.pipe(Layer.provide(ClientPluginCompiler.layer)),
			),
		),
	);
}
