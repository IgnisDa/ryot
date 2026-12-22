import { Schema } from "effect";

import { strictStruct } from "./schema/utils";

export const OAUTH_WEB_CLIENT_ID = "ryot-web";
export const OAUTH_NATIVE_CLIENT_ID = "ryot-native";
export const OAUTH_DEMO_WEB_CLIENT_ID = "ryot-demo-web";
export const OAUTH_IMPERSONATION_WEB_CLIENT_ID = "ryot-impersonation-web";
export const OAUTH_IMPERSONATION_NATIVE_CLIENT_ID = "ryot-impersonation-native";
export const OAUTH_IMPERSONATION_CLIENT_IDS = [
	OAUTH_IMPERSONATION_WEB_CLIENT_ID,
	OAUTH_IMPERSONATION_NATIVE_CLIENT_ID,
] as const;
export const OAUTH_BROWSER_EXTENSION_CLIENT_ID = "ryot-browser-extension";
/** Browsers derive these from the identity in the extension's manifest. */
export const OAUTH_BROWSER_EXTENSION_REDIRECT_URIS = [
	"https://fbcoomocnbbknmefmblinpiienfmbcgo.chromiumapp.org/",
	"https://0648802726f5a4a9cbecb42a5812f015e046c697.extensions.allizom.org/",
] as const;
export const OAUTH_NATIVE_APPLICATION_IDS = ["io.ryot.app", "io.ryot.app.dev"] as const;
export const OAUTH_WEB_CLIENT_IDS = [
	OAUTH_WEB_CLIENT_ID,
	OAUTH_DEMO_WEB_CLIENT_ID,
	OAUTH_IMPERSONATION_WEB_CLIENT_ID,
] as const;
export const OAUTH_NATIVE_CLIENT_IDS = [
	OAUTH_NATIVE_CLIENT_ID,
	OAUTH_IMPERSONATION_NATIVE_CLIENT_ID,
] as const;
export const OAUTH_CLIENT_IDS = [...OAUTH_WEB_CLIENT_IDS, ...OAUTH_NATIVE_CLIENT_IDS] as const;
export const REPORTING_TIME_ZONE_HEADER = "x-ryot-reporting-time-zone";
export const INTERFACE_LOCALE_HEADER = "x-ryot-interface-locale";
/** Sent as `restricted` by clients distributed through app stores; see entity schema `restriction`. */
export const CONTENT_RESTRICTION_HEADER = "x-ryot-content-restriction";

export const AccessClass = Schema.Literals(["standard", "demo"]);
export type AccessClass = typeof AccessClass.Type;

export const WebOAuthClientId = Schema.Literals(OAUTH_WEB_CLIENT_IDS);
export type WebOAuthClientId = typeof WebOAuthClientId.Type;

export const NativeOAuthClientId = Schema.Literals(OAUTH_NATIVE_CLIENT_IDS);
export type NativeOAuthClientId = typeof NativeOAuthClientId.Type;

export const OAuthClientId = Schema.Literals(OAUTH_CLIENT_IDS);
export type OAuthClientId = typeof OAuthClientId.Type;

export const NativeOAuthApplicationId = Schema.Literals(OAUTH_NATIVE_APPLICATION_IDS);
export type NativeOAuthApplicationId = typeof NativeOAuthApplicationId.Type;

export const OAUTH_READ_SCOPE = "ryot:read";
const OAUTH_WRITE_SCOPE = "ryot:write";
const OAUTH_UNATTENDED_WRITE_SCOPE = "ryot:write:unattended";
export const OAUTH_ACCESS_SCOPES = [
	OAUTH_READ_SCOPE,
	OAUTH_WRITE_SCOPE,
	OAUTH_UNATTENDED_WRITE_SCOPE,
] as const;
export const OAUTH_IDENTITY_SCOPES = ["openid", "profile", "email"] as const;
export const OAUTH_OFFLINE_ACCESS_SCOPE = "offline_access";
export const OAUTH_SCOPES = [
	...OAUTH_IDENTITY_SCOPES,
	OAUTH_OFFLINE_ACCESS_SCOPE,
	...OAUTH_ACCESS_SCOPES,
] as const;

export const OAUTH_BROWSER_SCOPE = "ryot:browser";
export const OAUTH_BROWSER_EXTENSION_SCOPES = [
	OAUTH_OFFLINE_ACCESS_SCOPE,
	OAUTH_BROWSER_SCOPE,
] as const;

export const OAuthAccessScope = Schema.Literals(OAUTH_ACCESS_SCOPES);
export type OAuthAccessScope = typeof OAuthAccessScope.Type;
export const isOAuthAccessScope = Schema.is(OAuthAccessScope);

export const WriteAccess = Schema.Literals(["none", "confirm", "unattended"]);
export type WriteAccess = typeof WriteAccess.Type;

export const writeAccessScopes = {
	none: [OAUTH_READ_SCOPE],
	unattended: OAUTH_ACCESS_SCOPES,
	confirm: [OAUTH_READ_SCOPE, OAUTH_WRITE_SCOPE],
} as const satisfies Record<WriteAccess, readonly OAuthAccessScope[]>;

export const writeAccessFromScopes = (scopes: readonly string[]): WriteAccess => {
	if (scopes.includes(OAUTH_WRITE_SCOPE) && scopes.includes(OAUTH_UNATTENDED_WRITE_SCOPE)) {
		return "unattended";
	}
	return scopes.includes(OAUTH_WRITE_SCOPE) ? "confirm" : "none";
};
export const OAuthScope = Schema.Literals([...OAUTH_SCOPES, OAUTH_BROWSER_SCOPE]);
export type OAuthScope = typeof OAuthScope.Type;
export const OAUTH_SCOPE = OAUTH_SCOPES.join(" ");

export const OAUTH_PKCE_METHOD = "S256";
export const OAUTH_ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const IMPERSONATION_HANDOFF_TTL_SECONDS = 60;
export const IMPERSONATION_SESSION_TTL_SECONDS = 60 * 60;
export const OAUTH_REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

export const OAUTH_CONSENT_DETAILS_PATH = "/api/auth/oauth2/consent-details";
export const OAuthConsentDetailsRequest = strictStruct({ oauth_query: Schema.String });

export const OAuthConsentDetails = strictStruct({
	clientName: Schema.String,
	redirectOrigin: Schema.String,
	scopes: Schema.NonEmptyArray(OAuthScope),
});
export type OAuthConsentDetails = typeof OAuthConsentDetails.Type;

export const OAUTH_LOGIN_PATH = "/oauth/login";
const OAUTH_CALLBACK_PATH = "/auth/callback";
const OAUTH_LOGOUT_CALLBACK_PATH = "/auth/logout/callback";

const OAUTH_ISSUER_PATH = "/api/auth";
export const OAUTH_TOKEN_PATH = "/api/auth/oauth2/token";
export const OAUTH_REVOKE_PATH = "/api/auth/oauth2/revoke";
export const OAUTH_USERINFO_PATH = "/api/auth/oauth2/userinfo";
export const OAUTH_AUTHORIZE_PATH = "/api/auth/oauth2/authorize";
export const OAUTH_END_SESSION_PATH = "/api/auth/oauth2/end-session";

export const ImpersonationAuthorization = strictStruct({
	nonce: Schema.String,
	state: Schema.String,
	redirectUri: Schema.String,
	codeChallenge: Schema.String,
	clientId: Schema.Literals(OAUTH_IMPERSONATION_CLIENT_IDS),
});
export type ImpersonationAuthorization = typeof ImpersonationAuthorization.Type;

export const ImpersonationSession = strictStruct({ expiresAt: Schema.Finite });
export type ImpersonationSession = typeof ImpersonationSession.Type;

export const getNativeOAuthCallbackUri = (applicationId: NativeOAuthApplicationId) =>
	`${applicationId}:${OAUTH_CALLBACK_PATH}`;
export const getNativeOAuthLogoutCallbackUri = (applicationId: NativeOAuthApplicationId) =>
	`${applicationId}:${OAUTH_LOGOUT_CALLBACK_PATH}`;
export const OAUTH_NATIVE_CALLBACK_URIS =
	OAUTH_NATIVE_APPLICATION_IDS.map(getNativeOAuthCallbackUri);
export const OAUTH_NATIVE_LOGOUT_CALLBACK_URIS = OAUTH_NATIVE_APPLICATION_IDS.map(
	getNativeOAuthLogoutCallbackUri,
);

export const isLoopbackOrigin = (origin: string) => {
	const { hostname } = new URL(origin);
	return (
		hostname === "[::1]" ||
		hostname === "localhost" ||
		hostname.endsWith(".localhost") ||
		/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)
	);
};

const fromOrigin = (origin: string, path: string) => new URL(path, origin).toString();

export const getMcpOAuthResource = (origin: string) => fromOrigin(origin, "/api/mcp");
export const getBrowserOAuthResource = (origin: string) => fromOrigin(origin, "/api/browser");
export const getMcpResourceMetadataUrl = (origin: string) =>
	fromOrigin(origin, "/.well-known/oauth-protected-resource/api/mcp");

export const getOAuthResource = (origin: string) => fromOrigin(origin, "/api");
export const getOAuthIssuer = (origin: string) => fromOrigin(origin, OAUTH_ISSUER_PATH);
export const getOAuthEndpoint = (origin: string, path: string) => fromOrigin(origin, path);

export const buildOAuthAuthorizationUrl = (
	origin: string,
	authorization: {
		readonly state: string;
		readonly nonce?: string;
		readonly scope?: string;
		readonly clientId: string;
		readonly resource?: string;
		readonly redirectUri: string;
		readonly codeChallenge: string;
	},
) => {
	const url = new URL(getOAuthEndpoint(origin, OAUTH_AUTHORIZE_PATH));
	url.search = new URLSearchParams({
		response_type: "code",
		state: authorization.state,
		client_id: authorization.clientId,
		redirect_uri: authorization.redirectUri,
		code_challenge_method: OAUTH_PKCE_METHOD,
		scope: authorization.scope ?? OAUTH_SCOPE,
		code_challenge: authorization.codeChallenge,
		resource: authorization.resource ?? getOAuthResource(origin),
		...(authorization.nonce === undefined ? {} : { nonce: authorization.nonce }),
	}).toString();
	return url.toString();
};
export const getWebOAuthCallbackUri = (origin: string) => fromOrigin(origin, OAUTH_CALLBACK_PATH);
export const getWebOAuthLogoutCallbackUri = (origin: string) =>
	fromOrigin(origin, OAUTH_LOGOUT_CALLBACK_PATH);
export const getWebOAuthRedirectUris = (origin: string) => [getWebOAuthCallbackUri(origin)];
export const getWebOAuthLogoutRedirectUris = (origin: string) => [
	getWebOAuthLogoutCallbackUri(origin),
];

export const OAuthTokenResponse = strictStruct({
	scope: Schema.String,
	token_type: Schema.String,
	expires_at: Schema.Finite,
	expires_in: Schema.Finite,
	access_token: Schema.String,
	id_token: Schema.optional(Schema.String),
	refresh_token: Schema.optional(Schema.String),
});
export type OAuthTokenResponse = typeof OAuthTokenResponse.Type;

export const OAuthUserInfoResponse = strictStruct({
	sub: Schema.String,
	name: Schema.optional(Schema.NullOr(Schema.String)),
	email: Schema.optional(Schema.NullOr(Schema.String)),
	impersonation: Schema.optional(ImpersonationSession),
	picture: Schema.optional(Schema.NullOr(Schema.String)),
	given_name: Schema.optional(Schema.NullOr(Schema.String)),
	family_name: Schema.optional(Schema.NullOr(Schema.String)),
	email_verified: Schema.optional(Schema.NullOr(Schema.Boolean)),
});
export type OAuthUserInfoResponse = typeof OAuthUserInfoResponse.Type;

export const BROWSER_SESSION_PATH = "/api/auth/browser-session";
export const BROWSER_SESSION_HEADER = "x-ryot-browser-session";
export const BrowserSessionExchange = strictStruct({
	clientId: WebOAuthClientId,
	code: Schema.NonEmptyString,
	nonce: Schema.NonEmptyString,
	codeVerifier: Schema.NonEmptyString,
});
export type BrowserSessionExchange = typeof BrowserSessionExchange.Type;
export const BrowserSessionProfile = Schema.Struct({
	...OAuthUserInfoResponse.fields,
	session: Schema.NonEmptyString,
	accessClass: Schema.Literals(["standard", "demo"]),
});
export type BrowserSessionProfile = typeof BrowserSessionProfile.Type;

export const PendingAuthorization = strictStruct({
	state: Schema.String,
	nonce: Schema.String,
	clientId: OAuthClientId,
	createdAt: Schema.Finite,
	redirectUri: Schema.String,
	destination: Schema.String,
	serverOrigin: Schema.String,
	codeVerifier: Schema.String,
});
export type PendingAuthorization = typeof PendingAuthorization.Type;

export const StoredTokenSet = strictStruct({
	scope: Schema.String,
	idToken: Schema.String,
	clientId: OAuthClientId,
	tokenType: Schema.String,
	accessToken: Schema.String,
	refreshToken: Schema.String,
	accessTokenExpiresAt: Schema.Finite,
});
export type StoredTokenSet = typeof StoredTokenSet.Type;

export const OAuthCallbackQuery = strictStruct({
	code: Schema.optional(Schema.String),
	error: Schema.optional(Schema.String),
	state: Schema.optional(Schema.String),
	error_description: Schema.optional(Schema.String),
});
export type OAuthCallbackQuery = typeof OAuthCallbackQuery.Type;

const OAuthCredential = strictStruct({
	clientId: Schema.String,
	kind: Schema.Literal("oauth"),
	sessionId: Schema.optional(Schema.String),
});
const ApiKeyCredential = strictStruct({ keyId: Schema.String, kind: Schema.Literal("api-key") });

export const AuthorizationContext = strictStruct({
	userId: Schema.String,
	accessClass: AccessClass,
	writeAccess: WriteAccess,
	impersonation: Schema.optional(ImpersonationSession),
	credential: Schema.Union([OAuthCredential, ApiKeyCredential]),
});
export type AuthorizationContext = typeof AuthorizationContext.Type;

const isFirstPartyClientId = Schema.is(OAuthClientId);

export const isFirstPartyCredential = (credential: AuthorizationContext["credential"]) =>
	credential.kind === "oauth" && isFirstPartyClientId(credential.clientId);
