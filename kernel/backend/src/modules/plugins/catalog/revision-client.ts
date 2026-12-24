import {
	PluginNotFoundError,
	type PluginRevisionClient,
} from "@ryot-io/contract/modules/plugins/schemas";
import type { PluginId, UserId } from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";

import { registeredPluginRoute } from "#modules/pages/preparation/prepare";

import { PluginRepository } from "../packages/repository";

export const makePluginRevisionClients = Effect.gen(function* () {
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
			gettingStarted: revision.gettingStarted,
			assistantStarters: revision.assistantStarters,
			hasRootRoute: registeredPluginRoute(revision.routes ?? {}, "/") !== null,
		} satisfies PluginRevisionClient;
	});
	return { forUser };
});
