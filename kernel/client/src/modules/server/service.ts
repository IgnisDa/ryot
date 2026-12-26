import {
	type ClientCompatibility,
	clientCompatibility,
} from "@ryot-io/contract/modules/system/client-compatibility";
import { Clock, Context, Duration, Effect, Layer } from "effect";

import { browserServerOrigin, type ServerOrigin } from "#/api/origin";
import { PublicApi } from "#/api/public";
import { isNativePlatform } from "#/modules/navigation/native-navigation";
import { ClientStorage } from "#/persistence/storage";

/** The release this client was built as, which it compares with the server it connects to. */
export const ClientRelease = Context.Reference<string>(
	"@ryot-io/kernel-client/modules/server/service/ClientRelease",
	{ defaultValue: () => import.meta.env.RYOT_VERSION },
);

const compatibilityTimeout = Duration.seconds(5);
const failedCheckRetry = Duration.seconds(30);

type KnownCompatibility =
	{ readonly failedAt: number } | { readonly compatibility: ClientCompatibility };

export class ServerService extends Context.Service<ServerService>()(
	"@ryot-io/kernel-client/modules/server/service/ServerService",
	{
		make: Effect.gen(function* () {
			const api = yield* PublicApi;
			const storage = yield* ClientStorage;
			const release = yield* ClientRelease;
			const known = new Map<ServerOrigin, KnownCompatibility>();
			const forgetCompatibility = Effect.sync(() => known.clear());

			const connect = Effect.fn("ServerService.connect")(function* (origin: ServerOrigin) {
				yield* api.checkHealth(origin);
				yield* storage.setServerSelection(origin);
				yield* forgetCompatibility;
			});

			/**
			 * Whether this client can use the server, or `undefined` when the server didn't answer in
			 * time. Answers are kept until forgotten; a failed check is retried only after a while, so
			 * an unreachable server doesn't delay every navigation.
			 */
			const compatibility = Effect.fn("ServerService.compatibility")(function* (
				origin: ServerOrigin,
			) {
				const now = yield* Clock.currentTimeMillis;
				const previous = known.get(origin);
				if (previous !== undefined && "compatibility" in previous) {
					return previous.compatibility;
				}
				if (
					previous !== undefined &&
					now - previous.failedAt < Duration.toMillis(failedCheckRetry)
				) {
					return undefined;
				}
				const server = yield* api.getServerCompatibility(origin).pipe(
					Effect.timeout(compatibilityTimeout),
					Effect.orElseSucceed(() => undefined),
				);
				if (server === undefined) {
					known.set(origin, { failedAt: now });
					return undefined;
				}
				const result = clientCompatibility(release, server);
				known.set(origin, { compatibility: result });
				return result;
			});

			const selected = isNativePlatform() ? storage.getServerSelection : browserServerOrigin;

			return { connect, selected, compatibility, forgetCompatibility };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
