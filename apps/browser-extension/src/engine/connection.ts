import { readServerCompatibility } from "@ryot-io/contract/modules/system/client-compatibility";
import {
	buildOAuthAuthorizationUrl,
	getBrowserOAuthResource,
	OAUTH_BROWSER_EXTENSION_CLIENT_ID,
	OAUTH_BROWSER_EXTENSION_SCOPES,
	OAuthCallbackQuery,
	type OAuthTokenResponse,
} from "@ryot-io/contract/oauth";
import { deriveCodeChallenge, generateOAuthRandomValue } from "@ryot-io/oauth-client/pkce";
import {
	exchangeOAuthCode,
	isOAuthTokenCurrent,
	isRefusedGrant,
	type OAuthGrantTarget,
	refreshOAuthTokens,
	revokeOAuthToken,
} from "@ryot-io/oauth-client/tokens";
import { Clock, Context, Effect, Layer, Schema, Semaphore } from "effect";
import { FetchHttpClient } from "effect/http";

import { type Connection, items, type Tokens } from "./state";
import { Store } from "./store";

export class ConnectionError extends Schema.TaggedError<
	ConnectionError,
	{ readonly brand: unique symbol }
>()("ConnectionError", {
	reason: Schema.Literals(["signed-out", "unreachable", "sign-in-failed"]),
}) {}

const grantTarget = (origin: string): OAuthGrantTarget => ({
	origin,
	resource: getBrowserOAuthResource(origin),
	clientId: OAUTH_BROWSER_EXTENSION_CLIENT_ID,
});

const received = (
	response: OAuthTokenResponse,
	previous?: Tokens,
): Effect.Effect<Tokens, ConnectionError> => {
	const refreshToken = response.refresh_token ?? previous?.refreshToken;
	return refreshToken === undefined
		? Effect.fail(new ConnectionError({ reason: "sign-in-failed" }))
		: Effect.succeed({
				refreshToken,
				accessToken: response.access_token,
				expiresAt: response.expires_at * 1000,
			});
};

/** Signs in through the page `authorize` opens, which answers the address it was sent back to. */
export const signIn = Effect.fn("signIn")(function* (input: {
	readonly origin: string;
	readonly redirectUri: string;
	readonly authorize: (url: string) => Effect.Effect<string | undefined>;
}) {
	const failed = new ConnectionError({ reason: "sign-in-failed" });
	const unreachable = new ConnectionError({ reason: "unreachable" });
	yield* readServerCompatibility(`${input.origin}/api`).pipe(
		Effect.timeout("10 seconds"),
		Effect.mapError(() => unreachable),
	);
	const target = grantTarget(input.origin);
	const state = generateOAuthRandomValue();
	const codeVerifier = generateOAuthRandomValue();
	const answer = yield* input.authorize(
		buildOAuthAuthorizationUrl(input.origin, {
			state,
			clientId: target.clientId,
			resource: target.resource,
			redirectUri: input.redirectUri,
			scope: OAUTH_BROWSER_EXTENSION_SCOPES.join(" "),
			codeChallenge: yield* deriveCodeChallenge(codeVerifier),
		}),
	);
	const parameters = answer === undefined ? null : URL.parse(answer)?.searchParams;
	const callback = yield* Schema.decodeEffect(
		Schema.Struct({ code: OAuthCallbackQuery.fields.code, state: OAuthCallbackQuery.fields.state }),
	)(Object.fromEntries(parameters ?? [])).pipe(Effect.mapError(() => failed));
	if (callback.code === undefined || callback.state !== state) {
		return yield* failed;
	}
	const response = yield* exchangeOAuthCode(yield* FetchHttpClient.Fetch, target, {
		codeVerifier,
		code: callback.code,
		redirectUri: input.redirectUri,
	}).pipe(
		Effect.mapError((error) =>
			error._tag === "OAuthEndpointError" && error.status < 500 ? failed : unreachable,
		),
	);
	const tokens = yield* received(response);
	const connection: Connection = { tokens, origin: input.origin };
	return connection;
});

/** The connected server's tokens, refreshed one at a time since each refresh token works once. */
export class Connections extends Context.Service<Connections>()(
	"@ryot-io/browser-extension/engine/connection/Connections",
	{
		make: Effect.gen(function* () {
			const store = yield* Store;
			const fetcher = yield* FetchHttpClient.Fetch;
			const lock = Semaphore.makeUnsafe(1);
			/** A current access token, or a new one when the server refused `rejected`. */
			const authorization = (rejected?: string) =>
				lock.withPermit(
					Effect.gen(function* () {
						const connection = yield* store.read(items.connection);
						if (!connection?.tokens) {
							return yield* new ConnectionError({ reason: "signed-out" });
						}
						const { origin, tokens } = connection;
						const now = yield* Clock.currentTimeMillis;
						if (tokens.accessToken !== rejected && isOAuthTokenCurrent(tokens.expiresAt, now)) {
							return { origin, token: tokens.accessToken };
						}
						const refreshed = yield* refreshOAuthTokens(
							fetcher,
							grantTarget(origin),
							tokens.refreshToken,
						).pipe(
							Effect.catch((error) =>
								Effect.gen(function* () {
									if (!isRefusedGrant(error)) {
										return yield* new ConnectionError({ reason: "unreachable" });
									}
									yield* store.write(items.connection, { origin, tokens: null });
									return yield* new ConnectionError({ reason: "signed-out" });
								}),
							),
							Effect.flatMap((response) => received(response, tokens)),
						);
						yield* store.write(items.connection, { origin, tokens: refreshed });
						return { origin, token: refreshed.accessToken };
					}),
				);
			/** Ends this browser's access on the server. It forgets the tokens whatever the answer. */
			const revoke = lock.withPermit(
				Effect.gen(function* () {
					const connection = yield* store.read(items.connection);
					if (connection?.tokens) {
						yield* revokeOAuthToken(fetcher, grantTarget(connection.origin), {
							kind: "refresh_token",
							value: connection.tokens.refreshToken,
						}).pipe(Effect.timeout("10 seconds"), Effect.ignore);
					}
				}),
			);
			return { revoke, authorization };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
