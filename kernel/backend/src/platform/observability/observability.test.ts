import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, FileSystem, Layer, Path } from "effect";
import { TestClock } from "effect/testing";

import { makeAppConfigLayer } from "#testing/effect";

import { ObservabilityLive } from "./observability";

// Starting and stopping ObservabilityLive is the behavior under test, so these tests build
// the layer in their own scope around a program that runs while the layer is alive.
const runObservabilityLifecycle = <E, R>(
	overrides: Parameters<typeof makeAppConfigLayer>[0],
	program: Effect.Effect<void, E, R>,
) =>
	Effect.scoped(
		Layer.build(
			Layer.effectDiscard(program).pipe(
				Layer.provide(ObservabilityLive),
				Layer.provide(makeAppConfigLayer(overrides)),
			),
		),
	);

layer(BunServices.layer)((test) => {
	test.effect(
		"writes only configured levels and flushes on shutdown",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				const root = yield* fs.makeTempDirectoryScoped({ prefix: "ryot-observability-" });
				const logFile = path.join(root, "nested", "ryot.log");

				yield* runObservabilityLifecycle(
					{ observability: { logging: { level: "Error", file: { path: logFile } } } },
					Effect.all([
						Effect.logDebug("excluded-debug-entry"),
						Effect.logInfo("excluded-info-entry"),
						Effect.logError("included-error-entry"),
					]),
				);

				const contents = yield* fs.readFileString(logFile);
				expect(contents).not.toContain("excluded-debug-entry");
				expect(contents).not.toContain("excluded-info-entry");
				expect(contents).toContain("included-error-entry");
			}),
		testTimeout,
	);

	test.effect(
		"rotates and compresses the structured log file",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				const root = yield* fs.makeTempDirectoryScoped({ prefix: "ryot-log-rotation-" });
				const logFile = path.join(root, "ryot.log");

				yield* runObservabilityLifecycle(
					{
						observability: {
							logging: { level: "Debug", file: { path: logFile, rotationSize: "300B" } },
						},
					},
					Effect.gen(function* () {
						yield* Effect.logDebug("x".repeat(600));
						yield* TestClock.adjust("1 second");
						yield* Effect.logDebug("rotation-trigger");
						yield* TestClock.adjust("1 second");
					}),
				);

				const entries = yield* fs.readDirectory(root);
				expect(entries).toContain("ryot.log");
				expect(entries.some((entry) => entry.endsWith(".gz"))).toBe(true);
			}),
		testTimeout,
	);
});
