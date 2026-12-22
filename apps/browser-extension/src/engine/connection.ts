import {
	getBrowserOAuthResource,
	getOAuthEndpoint,
	OAUTH_AUTHORIZE_PATH,
	OAUTH_BROWSER_EXTENSION_CLIENT_ID,
	OAUTH_BROWSER_EXTENSION_SCOPES,
	OAUTH_PKCE_METHOD,
	OAUTH_REVOKE_PATH,
	OAUTH_TOKEN_PATH,
	OAuthCallbackQuery,
	OAuthTokenResponse,
} from "@ryot-io/contract/oauth";
import { Clock, Context, Effect, Layer, Schema, Semaphore } from "effect";
import { HttpBody, HttpClient, HttpClientResponse } from "effect/http";

import { type Connection, items, type Tokens } from "./state";
import { Store } from "./store";

const REFRESH_WINDOW_MS = 60_000;

export class ConnectionError extends Schema.TaggedError<
	ConnectionError,
	{ readonly brand: unique symbol }
>()("ConnectionError", {
	reason: Schema.Literals(["signed-out", "unreachable", "sign-in-failed"]),
}) {}

const unreachable = () => new ConnectionError({ reason: "unreachable" });

const base64Url = (bytes: Uint8Array) =>
	btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");

const randomValue = () => base64Url(crypto.getRandomValues(new Uint8Array(32)));

const codeChallenge = (verifier: string) =>
	Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).pipe(
		Effect.map((digest) => base64Url(new Uint8Array(digest))),
	);

/** Asks for tokens. A `4xx` answer means the server refused the grant, not that it is unreachable. */
const requestTokens = Effect.fnUntraced(function* (
	origin: string,
	grant: Readonly<Record<string, string>>,
	previous?: Tokens,
) {
	const response = yield* HttpClient.post(getOAuthEndpoint(origin, OAUTH_TOKEN_PATH), {
		body: HttpBody.urlParams([
			["client_id", OAUTH_BROWSER_EXTENSION_CLIENT_ID],
			["resource", getBrowserOAuthResource(origin)],
			...Object.entries(grant),
		]),
	}).pipe(Effect.mapError(unreachable));
	if (response.status >= 400) {
		return yield* response.status < 500 && response.status !== 429
			? new ConnectionError({ reason: "signed-out" })
			: unreachable();
	}
	const tokens = yield* HttpClientResponse.schemaBodyJson(OAuthTokenResponse)(response).pipe(
		Effect.mapError(unreachable),
	);
	const refreshToken = tokens.refresh_token ?? previous?.refreshToken;
	return refreshToken === undefined
		? yield* new ConnectionError({ reason: "sign-in-failed" })
		: { refreshToken, accessToken: tokens.access_token, expiresAt: tokens.expires_at * 1000 };
});

/** Signs in through the page `authorize` opens, which answers the address it was sent back to. */
export const signIn = Effect.fn("signIn")(function* (input: {
	readonly origin: string;
	readonly redirectUri: string;
	readonly authorize: (url: string) => Effect.Effect<string | undefined>;
}) {
	const failed = new ConnectionError({ reason: "sign-in-failed" });
	const verifier = randomValue();
	const state = randomValue();
	const url = new URL(getOAuthEndpoint(input.origin, OAUTH_AUTHORIZE_PATH));
	url.search = new URLSearchParams({
		state,
		response_type: "code",
		redirect_uri: input.redirectUri,
		code_challenge_method: OAUTH_PKCE_METHOD,
		client_id: OAUTH_BROWSER_EXTENSION_CLIENT_ID,
		code_challenge: yield* codeChallenge(verifier),
		scope: OAUTH_BROWSER_EXTENSION_SCOPES.join(" "),
		resource: getBrowserOAuthResource(input.origin),
	}).toString();
	const answer = yield* input.authorize(url.toString());
	const parameters = answer === undefined ? null : URL.parse(answer)?.searchParams;
	const callback = yield* Schema.decodeEffect(
		Schema.Struct({ code: OAuthCallbackQuery.fields.code, state: OAuthCallbackQuery.fields.state }),
	)(Object.fromEntries(parameters ?? [])).pipe(Effect.mapError(() => failed));
	if (callback.code === undefined || callback.state !== state) {
		return yield* failed;
	}
	const tokens = yield* requestTokens(input.origin, {
		code: callback.code,
		code_verifier: verifier,
		redirect_uri: input.redirectUri,
		grant_type: "authorization_code",
	}).pipe(Effect.mapError((error) => (error.reason === "signed-out" ? failed : error)));
	const connection: Connection = { tokens, origin: input.origin };
	return connection;
});

/** The connected server's tokens, refreshed one at a time since each refresh token works once. */
export class Connections extends Context.Service<Connections>()(
	"@ryot-io/browser-extension/engine/connection/Connections",
	{
		make: Effect.gen(function* () {
			const store = yield* Store;
			const http = yield* HttpClient.HttpClient;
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
						if (tokens.accessToken !== rejected && tokens.expiresAt - REFRESH_WINDOW_MS > now) {
							return { origin, token: tokens.accessToken };
						}
						const refreshed = yield* requestTokens(
							origin,
							{ grant_type: "refresh_token", refresh_token: tokens.refreshToken },
							tokens,
						).pipe(
							Effect.provideService(HttpClient.HttpClient, http),
							Effect.tapError((error) =>
								error.reason === "signed-out"
									? store.write(items.connection, { origin, tokens: null })
									: Effect.void,
							),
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
						yield* http
							.post(getOAuthEndpoint(connection.origin, OAUTH_REVOKE_PATH), {
								body: HttpBody.urlParams({
									token_type_hint: "refresh_token",
									token: connection.tokens.refreshToken,
									client_id: OAUTH_BROWSER_EXTENSION_CLIENT_ID,
								}),
							})
							.pipe(Effect.timeout("10 seconds"), Effect.ignore);
					}
				}),
			);
			return { revoke, authorization };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
