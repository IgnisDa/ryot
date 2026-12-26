import { expect } from "bun:test";

import { PluginConflictError, PluginRequestError } from "@ryot-io/contract/modules/plugins/schemas";
import { UserId } from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import {
	insertManagedAsset,
	managedAssetProperty,
} from "#lib/domain/managed-asset-writes.test-support";
import { databaseLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import {
	exampleSystemInstallation,
	exampleSystemPlugin,
	failureOf,
	FakeInstallationDependencies,
	type FakeInstallationOptions,
	installationLayer,
	installationRow,
	privateInstallation,
	privateManifest,
	privatePlugin,
	storedPrivatePlugin,
	systemEntry,
	unreadableInstallation,
	unreadableOptions,
	unreadablePlugin,
	userId,
} from "./harness.test-support";
import { PluginInstallationService } from "./service";

const makeLayer = (options: FakeInstallationOptions = {}) =>
	installationLayer(options).pipe(Layer.provideMerge(databaseLayer));

const assetConfiguredPlugin = storedPrivatePlugin(
	privateManifest({
		configSchema: { unknownKeys: "strict", fields: { image: managedAssetProperty } },
	}),
);
const assetConfiguredInstallation = installationRow({ pluginId: assetConfiguredPlugin.id });

layer(
	installationLayer({
		privatePlugins: [assetConfiguredPlugin],
		installations: [assetConfiguredInstallation],
	}).pipe(Layer.provideMerge(isolatedDatabaseLayer("plugin_installation_service"))),
)("plugin installation harness", (test) => {
	test.effect(
		"rejects installation settings that reference another user's managed asset",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const foreign = yield* insertManagedAsset(UserId.make("installation-asset-foreign"));
				assertExitFails(
					yield* Effect.exit(
						service.updateInstallation(userId, assetConfiguredInstallation.id, {
							config: { image: foreign },
						}),
					),
					new PluginRequestError({ reason: { code: "asset-forbidden" } }),
				);
				expect(yield* fake.updated).toEqual([]);
			}),
		testTimeout,
	);
});

layer(makeLayer({ installations: [exampleSystemInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"refuses to uninstall a system plugin through the private path",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					yield* fake.loadSystemPlugin(exampleSystemPlugin);
					const failure = failureOf(
						yield* Effect.exit(
							service.uninstallPlugin(userId, exampleSystemInstallation.id, "example-activation"),
						),
					);
					assert(failure instanceof PluginConflictError);
					expect(failure.reason).toEqual<unknown>({
						code: "system-plugin",
						pluginId: exampleSystemPlugin.id,
					});
				}),
			testTimeout,
		);
	},
);

layer(makeLayer({ privatePlugins: [privatePlugin], installations: [privateInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"replays a committed private uninstall without repeating the write",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const first = yield* service.uninstallPlugin(
						userId,
						privateInstallation.id,
						privatePlugin.activationId,
					);
					expect(
						yield* service.uninstallPlugin(
							userId,
							privateInstallation.id,
							privatePlugin.activationId,
						),
					).toEqual(first);
					expect(yield* fake.removed).toEqual([privateInstallation.id]);
					expect(yield* fake.deactivated).toEqual([privatePlugin.id]);
					expect(yield* fake.retirementEvents).toEqual([
						`fence:${privateInstallation.id}:transaction`,
						`cleanup:${privateInstallation.id}:root`,
						`remove:${privateInstallation.id}:transaction`,
					]);
				}),
			testTimeout,
		);
	},
);

layer(
	makeLayer({
		hasIntegrationReferences: true,
		privatePlugins: [privatePlugin],
		installations: [privateInstallation],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"fences a private uninstall on the exact installation being removed",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const failure = failureOf(
					yield* Effect.exit(
						service.uninstallPlugin(userId, privateInstallation.id, privatePlugin.activationId),
					),
				);
				assert(failure instanceof PluginConflictError);
				expect(failure.reason.code).toBe("integration-referenced");
				expect(yield* fake.integrationFences).toEqual([
					{ pluginId: privatePlugin.id, pluginInstallationId: privateInstallation.id },
				]);
				expect(yield* fake.deactivated).toEqual([]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		hasDefinitionReferences: true,
		privatePlugins: [privatePlugin],
		installations: [privateInstallation],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"keeps a private plugin referenced by persisted definitions",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const failure = failureOf(
					yield* Effect.exit(
						service.uninstallPlugin(userId, privateInstallation.id, privatePlugin.activationId),
					),
				);
				assert(failure instanceof PluginConflictError);
				expect(failure.reason.code).toBe("entity-referenced");
				expect(yield* fake.deactivated).toEqual([]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		cleanupFailsOnce: true,
		privatePlugins: [privatePlugin],
		installations: [privateInstallation],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"retries interrupted installation cleanup before recording uninstall or removing the owner",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fake = yield* FakeInstallationDependencies;
				expect(
					(yield* Effect.exit(
						service.uninstallPlugin(userId, privateInstallation.id, privatePlugin.activationId),
					))._tag,
				).toBe("Failure");
				expect(yield* fake.removed).toEqual([]);
				expect(yield* fake.deactivated).toEqual([]);
				yield* service.uninstallPlugin(userId, privateInstallation.id, privatePlugin.activationId);
				expect(yield* fake.retirementEvents).toEqual([
					`fence:${privateInstallation.id}:transaction`,
					`cleanup:${privateInstallation.id}:root`,
					`fence:${privateInstallation.id}:transaction`,
					`cleanup:${privateInstallation.id}:root`,
					`remove:${privateInstallation.id}:transaction`,
				]);
			}),
		testTimeout,
	);
});

layer(makeLayer(unreadableOptions))("plugin installation harness", (test) => {
	test.effect(
		"uninstalls a plugin whose retained revision this release can't read",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				expect(
					yield* service.uninstallPlugin(
						userId,
						unreadableInstallation.id,
						unreadablePlugin.activationId,
					),
				).toEqual<unknown>({ id: unreadableInstallation.id, pluginId: unreadablePlugin.id });
				expect(yield* fake.deactivated).toEqual([unreadablePlugin.id]);
				expect(yield* fake.removed).toEqual([unreadableInstallation.id]);
			}),
		testTimeout,
	);
});

layer(makeLayer({ privatePlugins: [privatePlugin], installations: [privateInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"uninstalls a private plugin shadowed by a newly shipped slug",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					yield* fake.loadSystemPlugin(
						systemEntry(privateManifest({ metadata: { ...privateManifest().metadata } })),
					);
					const removed = yield* service.uninstallPlugin(
						userId,
						privateInstallation.id,
						privatePlugin.activationId,
					);
					expect(removed).toEqual<unknown>({
						id: privateInstallation.id,
						pluginId: privatePlugin.id,
					});
					expect(yield* fake.deactivated).toEqual([privatePlugin.id]);
					expect(yield* fake.removed).toEqual([privateInstallation.id]);
				}),
			testTimeout,
		);
	},
);
