import type { PluginPackageId, UserId } from "@ryot-io/contract/schema/brands";
import { Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";

import { PluginInstallationRepository } from "./installations/repository";
import { PluginRevisionActivationLive } from "./layer";
import { PluginIngestionLock } from "./packages/ingestion-lock";
import { PluginRepository } from "./packages/repository";
import { SystemPlugins } from "./packages/system";
import { recordedAsBuilt } from "./source.test-support";

type Plugins = PluginRepository["Service"];
type Installations = PluginInstallationRepository["Service"];

export const pluginRepositoriesLayer = Layer.merge(
	PluginRepository.layer,
	PluginInstallationRepository.layer,
);

export const userPluginIngestionLayer = PluginIngestionLock.layer.pipe(
	Layer.provide(
		Layer.succeed(SystemPlugins, { sources: [], packageIds: new Set<PluginPackageId>() }),
	),
	Layer.provide(PluginRevisionActivationLive),
);

export const persistUserPlugin = Effect.fn(function* (
	...input: Parameters<PluginIngestionLock["Service"]["stageUserPlugin"]>
) {
	const ingestion = yield* PluginIngestionLock;
	const staged = yield* ingestion.stageUserPlugin(...input);
	return yield* ingestion.activateUserPlugin(input[1].ownerId, staged);
});

export const persistPluginPackage = Effect.fn(function* (
	plugin: Parameters<Plugins["persist"]>[0],
	identity: Parameters<Plugins["persist"]>[1],
) {
	const plugins = yield* PluginRepository;
	return yield* (yield* DatabaseSession).transaction(
		plugins
			.lockIngestion()
			.pipe(Effect.andThen(plugins.persist(recordedAsBuilt(plugin), identity))),
	);
});

export const persistKernelScript = (script: Parameters<Plugins["persistKernelScript"]>[0]) =>
	Effect.flatMap(PluginRepository, (plugins) => plugins.persistKernelScript(script));

export const resolveEnvironmentConfigs = Effect.flatMap(PluginRepository, (plugins) =>
	plugins.resolveEnvironmentConfigs(),
);

export const findActiveSystemPlugin = (pluginId: string) =>
	Effect.flatMap(PluginRepository, (plugins) => plugins.findActiveSystemPluginById(pluginId));

export const listActiveSystemPlugins = Effect.flatMap(PluginRepository, (plugins) =>
	plugins.listActiveSystemPlugins(),
);

export const setEnvironmentConfigRevision = (
	...input: Parameters<Plugins["setEnvironmentConfigRevision"]>
) => Effect.flatMap(PluginRepository, (plugins) => plugins.setEnvironmentConfigRevision(...input));

export const deactivatePlugin = (pluginId: string) =>
	Effect.flatMap(PluginRepository, (plugins) => plugins.deactivate(pluginId));

export const installForUser = (
	input: Partial<Parameters<Installations["upsertState"]>[0]> &
		Pick<Parameters<Installations["upsertState"]>[0], "userId" | "pluginId">,
) =>
	Effect.flatMap(PluginInstallationRepository, (installations) =>
		installations.upsertState({
			config: {},
			sortOrder: 0,
			health: "ready",
			isHidden: false,
			...input,
		}),
	);

export const configureInstallation = (id: string, config: Record<string, unknown>) =>
	Effect.flatMap(PluginInstallationRepository, (installations) =>
		installations.updateState({ id, config, sortOrder: 0, isHidden: false }),
	);

export const updateInstallationHealth = (input: Parameters<Installations["updateHealth"]>[0]) =>
	Effect.flatMap(PluginInstallationRepository, (installations) =>
		installations.updateHealth(input),
	);

export const uninstallInstallation = (id: string) =>
	Effect.flatMap(PluginInstallationRepository, (installations) => installations.remove(id));

export const findInstallation = (id: string) =>
	Effect.flatMap(PluginInstallationRepository, (installations) => installations.findById(id));

export const provisionSystemInstallations = (userId: UserId) =>
	Effect.flatMap(PluginInstallationRepository, (installations) =>
		installations.provisionSystemInstallationsForUser(userId),
	);

export const beginIngestionRetirement = (userId: UserId, installationId: string) =>
	Effect.flatMap(PluginInstallationRepository, (installations) =>
		installations.beginIngestionRetirement(userId, installationId),
	);

export const quarantinePackageIdentityConflicts = Effect.fn(function* (packageId: PluginPackageId) {
	const plugins = yield* PluginRepository;
	const installations = yield* PluginInstallationRepository;
	return yield* (yield* DatabaseSession).transaction(
		plugins
			.lockIngestion()
			.pipe(Effect.andThen(installations.quarantinePackageIdentityConflicts(packageId))),
	);
});
