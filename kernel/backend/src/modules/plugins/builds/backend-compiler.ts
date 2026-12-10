import { BunServices } from "@effect/platform-bun";
import { CompilerWorkerUnavailable } from "@ryot-io/compiler-worker/pool";
import { makePluginPackageCompilerSupervisor } from "@ryot-io/plugin-backend-compiler/supervisor";
import {
	compilerPluginDiagnostics,
	pluginBuildFailure,
	PluginBuildUnavailable,
} from "@ryot-io/plugin-build/diagnostics";
import { PluginBackendCompiler } from "@ryot-io/plugin-build/ports";
import { Effect, Layer } from "effect";

import { compilerWorkerPath } from "#platform/process/compiler-worker";

/** A compiler worker that could not run makes the build unavailable; any other failure is the source's. */
export const compilerBuildError = (
	error: CompilerWorkerUnavailable | Parameters<typeof compilerPluginDiagnostics>[0],
) =>
	error instanceof CompilerWorkerUnavailable
		? new PluginBuildUnavailable({ message: error.message })
		: pluginBuildFailure(compilerPluginDiagnostics(error));

/** The build's backend compiler port, on its own plugin package compiler worker pool. */
export const PluginBackendCompilerLive = Layer.effect(
	PluginBackendCompiler,
	Effect.gen(function* () {
		const supervisor = yield* makePluginPackageCompilerSupervisor({
			workerPath: yield* compilerWorkerPath(
				"@ryot-io/plugin-backend-compiler/worker",
				"plugin-backend-compiler-worker.js",
			),
		});
		return PluginBackendCompiler.of({
			compile: (input) => supervisor.compile(input).pipe(Effect.mapError(compilerBuildError)),
		});
	}).pipe(Effect.orDie),
).pipe(Layer.provide(BunServices.layer));
