import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { fixtureManifest, testPluginPackageId } from "@ryot-io/contract/testing";
import { compilerPlatformLayer } from "@ryot-io/plugin-build/vite/platform";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Cause, Context, Effect, Exit, Layer } from "effect";

import { DefinitionRepository } from "#modules/definitions/repository";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { PluginCatalogInvalidator } from "../catalog/events";
import { PluginInstallationRepository } from "../installations/repository";
import { loadPluginSource, normalizeInMemorySource } from "../source.test-support";
import { fixturePackageRoot } from "../test-support";
import { PluginIngestionRetirement } from "./ingestion-retirement";
import { PluginIngestionService } from "./ingestion-service";
import { normalizePluginPackage } from "./pipeline";
import { PluginRepository } from "./repository";
import { PluginRevisionActivation } from "./revision-activation";
import { SystemPlugins } from "./system";
import {
	makePluginValidationWorker,
	PLUGIN_VALIDATION_WORKER_LIMITS,
	PluginValidationWorker,
} from "./validation-worker";
import { heavyDefinitionBaseline } from "./validation-worker.test-support";

const ingestionService = (timeoutMs: number, validatorHash = "validator") =>
	PluginIngestionService.layer.pipe(
		Layer.provide(
			Layer.mergeAll(
				Layer.effect(
					PluginValidationWorker,
					makePluginValidationWorker({ ...PLUGIN_VALIDATION_WORKER_LIMITS, timeoutMs }).pipe(
						Effect.orDie,
						Effect.map(({ session }) => ({ session, validatorHash })),
					),
				).pipe(Layer.provide(BunServices.layer)),
				Layer.mock(DefinitionRepository)({
					readKernelSource: Effect.sync(heavyDefinitionBaseline),
				}),
				Layer.succeed(SystemPlugins, { sources: [], packageIds: new Set<PluginPackageId>() }),
				Layer.succeed(PluginRevisionActivation, { activated: () => Effect.void }),
				Layer.succeed(PluginIngestionRetirement, { retire: () => Effect.void }),
				Layer.succeed(PluginCatalogInvalidator, { all: Effect.void, user: () => Effect.void }),
			),
		),
		Layer.provideMerge(Layer.merge(PluginRepository.layer, PluginInstallationRepository.layer)),
	);

const database = Layer.merge(
	isolatedDatabaseLayer("plugin_ingestion_validation"),
	compilerPlatformLayer,
);
const ingestionLayer = (timeoutMs: number) =>
	ingestionService(timeoutMs).pipe(Layer.provideMerge(database));

const expectNoPlugins = Effect.gen(function* () {
	const repository = yield* PluginRepository;
	const session = yield* DatabaseSession;
	expect(yield* repository.listActiveSystemPlugins()).toEqual([]);
	expect(
		yield* session.run((db) => db.select({ id: tables.plugin.id }).from(tables.plugin)),
	).toEqual([]);
	expect(
		yield* session.run((db) =>
			db.select({ id: tables.pluginRevision.id }).from(tables.pluginRevision),
		),
	).toEqual([]);
});

const expectWorkerUnavailable = (exit: Exit.Exit<unknown, unknown>) => {
	assert(Exit.isFailure(exit));
	expect(Cause.squash(exit.cause)).toMatchObject({ _tag: "CompilerWorkerUnavailable" });
};

layer(ingestionLayer(1), { excludeTestServices: true })((test) => {
	test.effect(
		"fails a system install whose source check outlasts the worker time limit",
		() =>
			Effect.gen(function* () {
				const ingestion = yield* PluginIngestionService;
				const source = yield* loadPluginSource(fixturePackageRoot(), fixtureManifest());

				expectWorkerUnavailable(yield* Effect.exit(ingestion.installPlugin(source)));
				yield* expectNoPlugins;
			}),
		testTimeout,
	);
});

layer(ingestionLayer(500), { excludeTestServices: true })((test) => {
	test.effect(
		"rolls back a persisted system package whose definition set outlasts the worker time limit",
		() =>
			Effect.gen(function* () {
				const ingestion = yield* PluginIngestionService;
				const repository = yield* PluginRepository;
				const source = yield* loadPluginSource(fixturePackageRoot(), fixtureManifest());
				const normalized = normalizePluginPackage(yield* normalizeInMemorySource(source));

				const exit = yield* Effect.exit(
					ingestion.synchronizeSystemPlugins(
						[],
						repository.persist(normalized, { ownerId: null, scope: "system" }),
					),
				);

				expectWorkerUnavailable(exit);
				yield* expectNoPlugins;
			}),
		testTimeout,
	);
});

layer(database, { excludeTestServices: true })((test) => {
	test.effect(
		"reuses the last successful full definition check only for identical inputs and validator",
		() =>
			Effect.gen(function* () {
				const synchronize = Effect.fnUntraced(function* (
					timeoutMs: number,
					validatorHash?: string,
				) {
					const services = yield* Layer.build(ingestionService(timeoutMs, validatorHash));
					yield* Context.get(services, PluginIngestionService).synchronizeSystemPlugins(
						[],
						Effect.void,
					);
				});
				yield* synchronize(60_000);
				yield* synchronize(1);
				expectWorkerUnavailable(yield* Effect.exit(synchronize(1, "changed")));
				yield* synchronize(1);
			}),
		testTimeout,
	);
});
layer(ingestionLayer(60_000), { excludeTestServices: true })((test) => {
	test.effect(
		"rejecting one declaration rolls back every bundled revision and the validation record",
		() =>
			Effect.gen(function* () {
				const ingestion = yield* PluginIngestionService;
				const first = yield* loadPluginSource(fixturePackageRoot(), fixtureManifest());
				const invalid = fixtureManifest(testPluginPackageId());
				const [signal] = invalid.signalSchemas;
				assert(signal);
				const second = yield* loadPluginSource(fixturePackageRoot(), {
					...invalid,
					signalSchemas: [{ ...signal, notificationHookSlug: "missing.notification" }],
				});
				const exit = yield* Effect.exit(
					ingestion.synchronizeSystemPlugins([first, second], Effect.void),
				);
				assert(Exit.isFailure(exit));
				expect(Cause.squash(exit.cause)).toMatchObject({ _tag: "PluginValidationError" });
				yield* expectNoPlugins;
				const session = yield* DatabaseSession;
				expect(
					yield* session.run((db) => db.select().from(tables.systemDefinitionValidation)),
				).toEqual([]);
			}),
		testTimeout,
	);
});
