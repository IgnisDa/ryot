import {
	PluginNotFoundError,
	type PluginRevisionClient,
} from "@ryot-io/contract/modules/plugins/schemas";
import type { PluginId, UserId } from "@ryot-io/contract/schema/brands";
import { Context, Effect, Layer } from "effect";

import { registeredPluginRoute } from "#modules/pages/preparation/prepare";

import { PluginRepository } from "../packages/repository";

export class PluginRevisionClients extends Context.Service<PluginRevisionClients>()(
	"@ryot-io/kernel-backend/modules/plugins/catalog/revision-client/PluginRevisionClients",
	{
		make: Effect.gen(function* () {
			const plugins = yield* PluginRepository;
			const forUser = Effect.fn("PluginRevisionClients.forUser")(function* (input: {
				readonly userId: UserId;
				readonly pluginId: PluginId;
				readonly contentHash: string;
			}) {
				const revision = yield* plugins.findRevisionClient(input.pluginId, input.contentHash);
				if (revision === null || (revision.ownerId !== null && revision.ownerId !== input.userId)) {
					return yield* new PluginNotFoundError({
						reason: { code: "plugin-not-found", pluginId: input.pluginId },
					});
				}
				return {
					...(revision.capabilities === null ? {} : { capabilities: revision.capabilities }),
					clientEntities: revision.clientEntities,
					assistantStarters: revision.assistantStarters,
					hasRootRoute: registeredPluginRoute(revision.routes ?? {}, "/") !== null,
				} satisfies PluginRevisionClient;
			});
			return { forUser };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
