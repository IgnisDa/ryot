import { Capacitor, registerPlugin } from "@capacitor/core";
import { Context, Effect, Layer, Schema } from "effect";

import type { ServerOrigin } from "#/api/origin";

type NativeLocalNetwork = {
	readonly request: () => Promise<{ readonly granted: boolean }>;
	readonly needsPermission: (options: {
		readonly host: string;
	}) => Promise<{ readonly needed: boolean }>;
};

const native = registerPlugin<NativeLocalNetwork>("LocalNetwork");

class LocalNetworkError extends Schema.TaggedError<
	LocalNetworkError,
	{ readonly brand: unique symbol }
>()("LocalNetworkError", { cause: Schema.Unknown }) {}

const localNetworkError = (cause: unknown) => new LocalNetworkError({ cause });

/** Android's permission to reach servers on the local network. Other platforms never need it. */
export class LocalNetwork extends Context.Service<
	LocalNetwork,
	{
		readonly request: Effect.Effect<boolean, LocalNetworkError>;
		readonly needsPermission: (origin: ServerOrigin) => Effect.Effect<boolean, LocalNetworkError>;
	}
>()("@ryot-io/kernel-client/modules/server/local-network/LocalNetwork") {}

export const LocalNetworkLive = Layer.sync(LocalNetwork, () => {
	const android = Capacitor.getPlatform() === "android";
	return {
		request: android
			? Effect.tryPromise({ catch: localNetworkError, try: () => native.request() }).pipe(
					Effect.map(({ granted }) => granted),
				)
			: Effect.succeed(true),
		needsPermission: (origin) =>
			android
				? Effect.tryPromise({
						catch: localNetworkError,
						try: () =>
							native.needsPermission({ host: new URL(origin).hostname.replaceAll(/^\[|\]$/g, "") }),
					}).pipe(Effect.map(({ needed }) => needed))
				: Effect.succeed(false),
	};
});
