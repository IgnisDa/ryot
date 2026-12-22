import { OAUTH_REVOKE_PATH, OAUTH_TOKEN_PATH, OAuthTokenResponse } from "@ryot-io/contract/oauth";
import { Effect, Schema } from "effect";

import { OAuthEndpointError, type OAuthFetch, postOAuthForm, readJson } from "./endpoint";

/** A new access token is asked for this long before the current one expires. */
const REFRESH_WINDOW_MS = 60_000;

export type OAuthGrantTarget = {
	readonly origin: string;
	readonly clientId: string;
	readonly resource: string;
};

const requestTokens = (
	fetcher: OAuthFetch,
	{ origin, clientId, resource }: OAuthGrantTarget,
	grant: Readonly<Record<string, string>>,
) =>
	postOAuthForm(fetcher, origin, OAUTH_TOKEN_PATH, {
		resource,
		client_id: clientId,
		...grant,
	}).pipe(Effect.flatMap(readJson), Effect.flatMap(Schema.decodeUnknownEffect(OAuthTokenResponse)));

export const exchangeOAuthCode = (
	fetcher: OAuthFetch,
	target: OAuthGrantTarget,
	input: { readonly code: string; readonly redirectUri: string; readonly codeVerifier: string },
) =>
	requestTokens(fetcher, target, {
		code: input.code,
		redirect_uri: input.redirectUri,
		grant_type: "authorization_code",
		code_verifier: input.codeVerifier,
	});

export const refreshOAuthTokens = (
	fetcher: OAuthFetch,
	target: OAuthGrantTarget,
	refreshToken: string,
) => requestTokens(fetcher, target, { refresh_token: refreshToken, grant_type: "refresh_token" });

export const revokeOAuthToken = (
	fetcher: OAuthFetch,
	{ origin, clientId }: Pick<OAuthGrantTarget, "origin" | "clientId">,
	token: { readonly value: string; readonly kind: "access_token" | "refresh_token" },
) =>
	postOAuthForm(fetcher, origin, OAUTH_REVOKE_PATH, {
		token: token.value,
		client_id: clientId,
		token_type_hint: token.kind,
	}).pipe(Effect.asVoid);

/** Whether the server ended a sign-in. Any other failure may pass. */
export const isRefusedGrant = (error: unknown) =>
	error instanceof OAuthEndpointError && error.code === "invalid_grant";

export const isOAuthTokenCurrent = (expiresAt: number, now: number) =>
	expiresAt - now > REFRESH_WINDOW_MS;
