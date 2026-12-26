import {
	BROWSER_SESSION_PATH,
	BrowserSessionProfile,
	getOAuthEndpoint,
	getWebOAuthLogoutCallbackUri,
	OAUTH_END_SESSION_PATH,
	OAUTH_WEB_CLIENT_ID,
} from "@ryot-io/contract/oauth";
import { reserveTestPort } from "@ryot-io/testing/ports";
import { webRequest } from "@ryot-io/testing/web-request";
import { Effect, Schema } from "effect";

import {
	continueOAuthAuthorization,
	createAuthenticatedClient,
	exchangeOAuthTokens,
	getUserSettings,
	prepareOAuth,
	responseCookie,
} from "~/fixtures/kernel";
import { requirePresent } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";
import { startIsolatedApiServer } from "~/support/isolated-harness";

describe("Server that cannot reach its own FRONTEND_URL", () => {
	it.live("verifies the tokens it issued without requesting its public address", () =>
		Effect.gen(function* () {
			const { target } = yield* startIsolatedApiServer({
				label: "Unreachable frontend",
				frontendPort: yield* reserveTestPort,
			});
			const user = yield* createAuthenticatedClient(target);
			expect((yield* getUserSettings(user.client)).id).toBe<unknown>(user.userId);

			const browser = yield* prepareOAuth(target.apiUrl);
			const authorized = yield* continueOAuthAuthorization(browser, user.sessionCookie);
			const code = requirePresent(
				new URL(
					requirePresent(authorized.headers.get("location"), "Authorization did not redirect"),
					browser.serverOrigin,
				).searchParams.get("code"),
				"Authorization returned no code",
			);
			const exchange = yield* webRequest(`${browser.serverOrigin}${BROWSER_SESSION_PATH}`, {
				method: "POST",
				headers: { Origin: browser.frontendOrigin, "content-type": "application/json" },
				body: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
					code,
					nonce: browser.nonce,
					clientId: OAUTH_WEB_CLIENT_ID,
					codeVerifier: browser.codeVerifier,
				}),
			});
			expect(exchange.status).toBe(204);
			const profile = yield* webRequest(`${browser.serverOrigin}${BROWSER_SESSION_PATH}`, {
				headers: {
					Cookie: requirePresent(responseCookie(exchange), "Exchange set no browser session"),
				},
			});
			expect(profile.status).toBe(200);
			const { sub } = yield* Schema.decodeUnknownEffect(BrowserSessionProfile)(
				yield* Effect.promise(() => profile.json()),
			);
			expect(sub).toBe(user.userId);

			const logout = yield* prepareOAuth(target.apiUrl);
			const tokens = yield* exchangeOAuthTokens(
				yield* continueOAuthAuthorization(logout, user.sessionCookie),
				logout,
			);
			const endSessionUrl = new URL(getOAuthEndpoint(logout.serverOrigin, OAUTH_END_SESSION_PATH));
			endSessionUrl.search = new URLSearchParams({
				client_id: OAUTH_WEB_CLIENT_ID,
				post_logout_redirect_uri: getWebOAuthLogoutCallbackUri(logout.frontendOrigin),
				id_token_hint: requirePresent(tokens.id_token, "Token exchange returned no ID token"),
			}).toString();
			const endSession = yield* webRequest(endSessionUrl, { redirect: "manual" });
			expect(endSession.status).toBe(302);
			const redirect = new URL(
				requirePresent(endSession.headers.get("location"), "End-session did not redirect"),
			);
			expect(`${redirect.origin}${redirect.pathname}`).toBe(
				getWebOAuthLogoutCallbackUri(logout.frontendOrigin),
			);
		}),
	);
});
