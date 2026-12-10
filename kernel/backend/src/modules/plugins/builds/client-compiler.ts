import { BunServices } from "@effect/platform-bun";
import { PluginClientCompiler } from "@ryot-io/plugin-build/ports";
import { makeClientCompilerSupervisor } from "@ryot-io/plugin-client-compiler/supervisor";
import { Context, Effect, Layer } from "effect";

import { compilerWorkerPath } from "#platform/process/compiler-worker";

import { compilerBuildError } from "./backend-compiler";

export class ClientPluginCompiler extends Context.Service<ClientPluginCompiler>()(
	"@ryot-io/kernel-backend/modules/plugins/builds/client-compiler/ClientPluginCompiler",
	{
		make: Effect.gen(function* () {
			return yield* makeClientCompilerSupervisor({
				workerPath: yield* compilerWorkerPath(
					"@ryot-io/plugin-client-compiler/worker",
					"plugin-client-compiler-worker.js",
				),
			});
		}).pipe(Effect.orDie),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(BunServices.layer));
}

/** The build's client compiler port, on the client compiler worker pool page authoring shares. */
export const PluginClientCompilerLive = Layer.effect(
	PluginClientCompiler,
	Effect.gen(function* () {
		const compiler = yield* ClientPluginCompiler;
		return PluginClientCompiler.of({
			compile: (input) =>
				compiler
					.compilePlugin({ ...input, kind: "plugin" })
					.pipe(Effect.mapError(compilerBuildError)),
		});
	}),
);
