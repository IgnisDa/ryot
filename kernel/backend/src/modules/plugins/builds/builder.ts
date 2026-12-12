import { BunServices } from "@effect/platform-bun";
import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import type { UserId } from "@ryot-io/contract/schema/brands";
import type { PluginArchivePackage } from "@ryot-io/plugin-archive";
import type { PluginSourceTree } from "@ryot-io/plugin-archive/source";
import { buildPluginSource } from "@ryot-io/plugin-build/build";
import { PluginBuildUnavailable } from "@ryot-io/plugin-build/diagnostics";
import { oxlintPluginSourceLinter } from "@ryot-io/plugin-build/lint";
import {
	type PluginBackendCompiler,
	type PluginClientCompiler,
	PluginDeclarer,
	PluginDependencySources,
	type PluginSourceLinter,
} from "@ryot-io/plugin-build/ports";
import { SandboxExecutor } from "@ryot-io/sandbox/host/executor";
import { Context, Effect, Layer } from "effect";
import { SecureRandom } from "effect/crypto";

import { PluginSources } from "../sources/service";
import { PluginBackendCompilerLive } from "./backend-compiler";
import { ClientPluginCompiler, PluginClientCompilerLive } from "./client-compiler";
import { sandboxPluginDeclarer } from "./declaration-runner";

/** Resolves a build's dependencies to the plugins they name for its owner, as activation does. */
const ownerDependencySources = (sources: PluginSources["Service"], owner: UserId) =>
	PluginDependencySources.of({
		resolve: (reference) =>
			sources
				.dependency(owner, reference)
				.pipe(
					Effect.mapBoth({
						onSuccess: (source) => source ?? undefined,
						onFailure: (error) => new PluginBuildUnavailable({ message: error.message }),
					}),
				),
	});

/**
 * Builds plugin source trees on the server: supervised compiler workers compile them and sandbox runs
 * declare them, so no authored code runs in the server process; oxlint lints them in a child
 * process. Dependencies resolve for the build's owner.
 */
export class PluginSourceBuilder extends Context.Service<PluginSourceBuilder>()(
	"@ryot-io/kernel-backend/modules/plugins/builds/builder/PluginSourceBuilder",
	{
		make: Effect.gen(function* () {
			const sandbox = yield* SandboxExecutor;
			const sources = yield* PluginSources;
			const random = yield* SecureRandom.SecureRandom;
			const tools = yield* Effect.context<
				PluginSourceLinter | PluginClientCompiler | PluginBackendCompiler
			>();
			const build = Effect.fn("PluginSourceBuilder.build")(function* (input: {
				readonly owner: UserId;
				readonly lane: ExecutionLane;
				readonly ryotRelease: string;
				readonly tree: PluginSourceTree;
			}) {
				const { warnings, compiledClient, ...built } = yield* buildPluginSource(input).pipe(
					Effect.provideService(PluginDeclarer, sandboxPluginDeclarer({ random, sandbox }, input)),
					Effect.provideService(
						PluginDependencySources,
						ownerDependencySources(sources, input.owner),
					),
					Effect.provide(tools),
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
			Layer.mergeAll(
				PluginBackendCompilerLive,
				PluginClientCompilerLive.pipe(Layer.provide(ClientPluginCompiler.layer)),
				oxlintPluginSourceLinter().pipe(Layer.provide(BunServices.layer)),
			),
		),
	);
}
