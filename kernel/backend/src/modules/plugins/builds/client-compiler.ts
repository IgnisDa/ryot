import { BunServices } from "@effect/platform-bun";
import { makeClientCompilerSupervisor } from "@ryot-io/plugin-build/client/supervisor";
import { PluginClientCompiler } from "@ryot-io/plugin-build/ports";
import { Context, Effect, Layer } from "effect";

import { compilerWorkerPath } from "#platform/process/compiler-worker";

import { compilerBuildError } from "./backend-compiler";

export class ClientPluginCompiler extends Context.Service<ClientPluginCompiler>()(
	"@ryot-io/kernel-backend/modules/plugins/builds/client-compiler/ClientPluginCompiler",
	{
		make: Effect.gen(function* () {
			return yield* makeClientCompilerSupervisor({
				workerPath: yield* compilerWorkerPath(
					"@ryot-io/plugin-build/client/worker",
					"plugin-client-compiler-worker.js",
				),
			});
		}).pipe(Effect.orDie),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(BunServices.layer));
}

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
