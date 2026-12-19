import { BunRuntime, BunStdio } from "@effect/platform-bun";
import { Effect, Layer, Logger, Stdio, Stream } from "effect";

import { COMPILER_WORKER_READY, VERIFY_ENVIRONMENT_ARGUMENT } from "./protocol";

type CompilerWorkerEnvironment = { readonly verifyEnvironment: boolean };

export const runCompilerWorker = <R, E>(options: {
	readonly warmUp: Effect.Effect<unknown, unknown, R>;
	readonly handle: (request: string) => Effect.Effect<string, never, R>;
	readonly layer: (environment: CompilerWorkerEnvironment) => Layer.Layer<R, E>;
}) => {
	const environment = { verifyEnvironment: process.argv.includes(VERIFY_ENVIRONMENT_ARGUMENT) };
	const program = Effect.gen(function* () {
		const stdio = yield* Stdio.Stdio;
		yield* options.warmUp;
		yield* Stream.make(COMPILER_WORKER_READY).pipe(
			Stream.concat(
				stdio.stdin.pipe(
					Stream.decodeText(),
					Stream.splitLines,
					Stream.filter((request) => request !== ""),
					Stream.mapEffect(options.handle),
				),
			),
			Stream.map((line) => `${line}\n`),
			Stream.run(stdio.stdout()),
		);
	});
	// Stdout carries only protocol lines, so diagnostics and startup failures go to stderr.
	const logToStderr = Layer.succeed(Logger.LogToStderr, true);
	BunRuntime.runMain(
		program.pipe(
			Effect.tapCause(Effect.logError),
			Effect.provide(
				Layer.mergeAll(
					logToStderr,
					BunStdio.layer,
					options
						.layer(environment)
						.pipe(Layer.tapCause(Effect.logError), Layer.provide(logToStderr)),
				),
			),
		),
		{ disableErrorReporting: true },
	);
};
