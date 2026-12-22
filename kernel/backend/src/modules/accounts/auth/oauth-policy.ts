import type { OAuthOptions } from "@better-auth/oauth-provider";
import {
	getBrowserOAuthResource,
	getMcpOAuthResource,
	getOAuthResource,
	OAUTH_ACCESS_SCOPES,
	OAUTH_ACCESS_TOKEN_TTL_SECONDS,
	OAUTH_BROWSER_EXTENSION_CLIENT_ID,
	OAUTH_BROWSER_EXTENSION_SCOPES,
	OAUTH_BROWSER_SCOPE,
	OAUTH_IDENTITY_SCOPES,
	OAUTH_OFFLINE_ACCESS_SCOPE,
	OAUTH_READ_SCOPE,
	OAUTH_REFRESH_TOKEN_TTL_SECONDS,
	OAUTH_SCOPES,
	type OAuthScope,
} from "@ryot-io/contract/oauth";

export const oauthPolicy = {
	firstPartyScopes: OAUTH_SCOPES,
	requiredScopes: [OAUTH_READ_SCOPE],
	challengeScopes: OAUTH_ACCESS_SCOPES,
	defaultRegistrationScopes: OAUTH_ACCESS_SCOPES,
	thirdPartyScopes: [...OAUTH_IDENTITY_SCOPES, OAUTH_OFFLINE_ACCESS_SCOPE, ...OAUTH_ACCESS_SCOPES],
} as const;

export const oauthResourcePolicies = (origin: string) => ({
	api: {
		identifier: getOAuthResource(origin),
		accessTokenTtl: OAUTH_ACCESS_TOKEN_TTL_SECONDS,
		allowedScopes: [...oauthPolicy.firstPartyScopes],
		refreshTokenTtl: OAUTH_REFRESH_TOKEN_TTL_SECONDS,
	},
	mcp: {
		identifier: getMcpOAuthResource(origin),
		accessTokenTtl: OAUTH_ACCESS_TOKEN_TTL_SECONDS,
		allowedScopes: [...oauthPolicy.thirdPartyScopes],
		refreshTokenTtl: OAUTH_REFRESH_TOKEN_TTL_SECONDS,
	},
	browser: {
		identifier: getBrowserOAuthResource(origin),
		accessTokenTtl: OAUTH_ACCESS_TOKEN_TTL_SECONDS,
		refreshTokenTtl: OAUTH_REFRESH_TOKEN_TTL_SECONDS,
		allowedScopes: [...OAUTH_BROWSER_EXTENSION_SCOPES],
	},
});

const requiredBrowserScopes: readonly OAuthScope[] = [OAUTH_BROWSER_SCOPE];
const requiredDataScopes: readonly OAuthScope[] = oauthPolicy.requiredScopes;

export const requiredScopesForResource = (origin: string, resource: string) =>
	resource === getBrowserOAuthResource(origin) ? requiredBrowserScopes : requiredDataScopes;

export const consentPolicy = (
	origin: string,
	clientId: string,
): { readonly resource: string; readonly allowedScopes: readonly OAuthScope[] } => {
	const resources = oauthResourcePolicies(origin);
	const { identifier, allowedScopes } =
		clientId === OAUTH_BROWSER_EXTENSION_CLIENT_ID ? resources.browser : resources.mcp;
	return { allowedScopes, resource: identifier };
};

export const oauthProviderOptions = (origin: string) =>
	({
		resourcePrivileges: () => false,
		enforcePerClientResources: true,
		allowDynamicClientRegistration: true,
		allowUnauthenticatedClientRegistration: true,
		scopes: [...OAUTH_SCOPES, OAUTH_BROWSER_SCOPE],
		clientRegistrationDefaultApplicationType: "infer",
		clientPrivileges: ({ action }) => action === "create",
		resources: Object.values(oauthResourcePolicies(origin)),
		clientRegistrationAllowedScopes: [...oauthPolicy.thirdPartyScopes],
		clientRegistrationDefaultScopes: [...oauthPolicy.defaultRegistrationScopes],
		clientRegistrationDefaultResources: [oauthResourcePolicies(origin).mcp.identifier],
	}) satisfies Partial<OAuthOptions<readonly string[]>>;
