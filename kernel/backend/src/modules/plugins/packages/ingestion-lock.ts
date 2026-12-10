import { Context, Effect, Layer } from "effect";

import { PluginInstallationRepository } from "../installations/repository";
import { PluginRepository } from "./repository";
import { PluginRevisionActivation } from "./revision-activation";
import { SystemPlugins } from "./system";
import type { NormalizedPlugin, PluginPersistenceIdentity } from "./types";
import { validatePluginManifestPolicy } from "./validation";

type UserPluginPersistenceIdentity = PluginPersistenceIdentity & {
	readonly scope: "user";
	readonly ownerId: string;
};

export class PluginIngestionLock extends Context.Service<PluginIngestionLock>()(
	"@ryot-io/kernel-backend/modules/plugins/packages/ingestion-lock/PluginIngestionLock",
	{
		make: Effect.gen(function* () {
			const repository = yield* PluginRepository;
			const activation = yield* PluginRevisionActivation;
			const installations = yield* PluginInstallationRepository;
			const bundled = yield* SystemPlugins;

			const reservedSystemPackageIds = Effect.fn("PluginIngestionLock.reservedSystemPackageIds")(
				function* () {
					const active = yield* repository.listActiveSystemPlugins();
					return new Set([...bundled.packageIds, ...active.map(({ packageId }) => packageId)]);
				},
			);

			const stageUserPlugin = Effect.fn("PluginIngestionLock.stageUserPlugin")(function* (
				plugin: NormalizedPlugin,
				identity: UserPluginPersistenceIdentity,
			) {
				yield* repository.lockIngestionForUser(identity.ownerId);
				yield* validatePluginManifestPolicy(plugin.manifest, {
					scope: "user",
					systemPackageIds: yield* reservedSystemPackageIds(),
				});
				return yield* repository.persistRevision(plugin, identity);
			});

			const activateUserPlugin = Effect.fn("PluginIngestionLock.activateUserPlugin")(function* (
				ownerId: string,
				staged: { readonly pluginId: string; readonly pluginRevisionId: string },
			) {
				yield* repository.lockIngestionForUser(ownerId);
				yield* repository.activateRevision(staged);
				yield* installations.refreshClientConfigsForPlugin(staged.pluginId);
				yield* activation.activated(staged.pluginId);
				return staged.pluginId;
			});

			return { stageUserPlugin, activateUserPlugin, reservedSystemPackageIds };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
