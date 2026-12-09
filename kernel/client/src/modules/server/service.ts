import {
	type ClientCompatibility,
	clientCompatibility,
} from "@ryot-io/contract/modules/system/client-compatibility";
import { Context, Effect, Layer } from "effect";

import { browserServerOrigin, type ServerOrigin } from "#/api/origin";
import { PublicApi } from "#/api/public";
import { isNativePlatform } from "#/modules/navigation/native-navigation";
import { ClientStorage } from "#/persistence/storage";

/** The release this client was built as, which it compares with the server it connects to. */
export const ClientRelease = Context.Reference<string>(
	"@ryot-io/kernel-client/modules/server/service/ClientRelease",
	{ defaultValue: () => import.meta.env.RYOT_VERSION },
);

export class ServerService extends Context.Service<ServerService>()(
	"@ryot-io/kernel-client/modules/server/service/ServerService",
	{
		make: Effect.gen(function* () {
			const api = yield* PublicApi;
			const storage = yield* ClientStorage;
			const release = yield* ClientRelease;
			const compatibleServers = new Set<ServerOrigin>();
			const connect = Effect.fn("ServerService.connect")(function* (origin: ServerOrigin) {
				yield* api.checkHealth(origin);
				yield* storage.setServerSelection(origin);
			});

			// Only compatible answers are kept, so updating either side takes effect on the next check.
			const compatibility = Effect.fn("ServerService.compatibility")(function* (
				origin: ServerOrigin,
			) {
				if (compatibleServers.has(origin)) {
					return { code: "compatible" } satisfies ClientCompatibility;
				}
				const result = clientCompatibility(release, yield* api.getServerCompatibility(origin));
				if (result.code === "compatible") {
					compatibleServers.add(origin);
				}
				return result;
			});

			const selected = isNativePlatform() ? storage.getServerSelection : browserServerOrigin;

			return { connect, selected, compatibility };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
