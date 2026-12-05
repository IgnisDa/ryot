import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { fixtureManifest } from "@ryot-app/contract/testing";
import { validateDefinitionSet } from "@ryot-app/definitions/definition-set";
import { kernelDefinitionSource } from "@ryot-app/definitions/kernel-definitions";
import { assert } from "@ryot-app/testing/assert";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { compilerPlatformLayer } from "@ryot-app/vite-compiler/platform";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Fiber, Layer } from "effect";

import { loadPluginSource } from "../source.test-support";
import { fixturePackageRoot } from "../test-support";
import { normalizePluginSource } from "./pipeline";
import { makePluginValidationWorker, PLUGIN_VALIDATION_WORKER_LIMITS } from "./validation-worker";
import { heavyDefinitionBaseline } from "./validation-worker.test-support";

const EVENT_LOOP_TURNS = 100;

const manifest = fixtureManifest();
const entitySchema = manifest.entitySchemas[0];
assert(entitySchema);
const invalidPlugin = {
	id: "invalid",
	manifest: {
		...manifest,
		entitySchemas: [{ ...entitySchema, mergeIdentityProperties: ["missing"] }],
	},
};

layer(Layer.merge(BunServices.layer, compilerPlatformLayer), { excludeTestServices: true })(
	(test) => {
		test.effect(
			"returns the in-process validation error across the worker boundary",
			() =>
				Effect.gen(function* () {
					const { session } = yield* makePluginValidationWorker(PLUGIN_VALIDATION_WORKER_LIMITS);
					const worker = yield* session;
					const thrown = yield* Effect.try({
						catch: String,
						try: () => validateDefinitionSet(kernelDefinitionSource(), [invalidPlugin]),
					}).pipe(Effect.flip);

					const failure = yield* worker
						.validateDefinitionSet(kernelDefinitionSource(), [invalidPlugin])
						.pipe(Effect.flip);

					expect(failure).toMatchObject({ issues: [thrown], _tag: "PluginValidationError" });
					yield* worker.validateDefinitionSet(kernelDefinitionSource(), [
						{ manifest, id: "valid" },
					]);
				}).pipe(Effect.scoped),
			testTimeout,
		);

		test.effect(
			"checks a package source with the in-process content hash and errors",
			() =>
				Effect.gen(function* () {
					const { session } = yield* makePluginValidationWorker(PLUGIN_VALIDATION_WORKER_LIMITS);
					const worker = yield* session;
					const source = yield* loadPluginSource(fixturePackageRoot(), manifest);
					const missingCatalog = { ...source, catalogs: {} };

					expect(yield* worker.checkSource(source)).toBe(
						(yield* normalizePluginSource(source)).contentHash,
					);
					expect(yield* worker.checkSource(missingCatalog).pipe(Effect.flip)).toEqual(
						yield* normalizePluginSource(missingCatalog).pipe(Effect.flip),
					);
				}).pipe(Effect.scoped),
			testTimeout,
		);

		test.effect(
			"reports a worker that outlasts its time limit as unavailable",
			() =>
				Effect.gen(function* () {
					const { session } = yield* makePluginValidationWorker({
						...PLUGIN_VALIDATION_WORKER_LIMITS,
						timeoutMs: 1,
					});
					const worker = yield* session;

					const failure = yield* worker
						.validateDefinitionSet(heavyDefinitionBaseline(), [])
						.pipe(Effect.flip);

					expect(failure).toMatchObject({ _tag: "CompilerWorkerUnavailable" });
				}).pipe(Effect.scoped),
			testTimeout,
		);

		test.effect(
			"keeps the event loop responsive while the worker validates",
			() =>
				Effect.gen(function* () {
					const { session } = yield* makePluginValidationWorker(PLUGIN_VALIDATION_WORKER_LIMITS);
					const worker = yield* session;

					const startedAt = performance.now();
					const validation = yield* worker
						.validateDefinitionSet(heavyDefinitionBaseline(), [])
						.pipe(Effect.forkChild);
					let turns = 0;
					while (validation.pollUnsafe() === undefined && turns < EVENT_LOOP_TURNS) {
						yield* Effect.yieldNow;
						turns++;
					}
					yield* Fiber.join(validation);

					expect(turns).toBe(EVENT_LOOP_TURNS);
					expect(performance.now() - startedAt).toBeGreaterThan(500);
				}).pipe(Effect.scoped),
			testTimeout,
		);
	},
);
