import {
	getOAuthIssuer,
	getWebOAuthLogoutRedirectUris,
	getWebOAuthRedirectUris,
	OAUTH_BROWSER_EXTENSION_CLIENT_ID,
	OAUTH_BROWSER_EXTENSION_REDIRECT_URIS,
	OAUTH_BROWSER_EXTENSION_SCOPES,
	OAUTH_DEMO_WEB_CLIENT_ID,
	OAUTH_IMPERSONATION_NATIVE_CLIENT_ID,
	OAUTH_IMPERSONATION_WEB_CLIENT_ID,
	OAUTH_NATIVE_CALLBACK_URIS,
	OAUTH_NATIVE_CLIENT_ID,
	OAUTH_NATIVE_LOGOUT_CALLBACK_URIS,
	OAUTH_WEB_CLIENT_ID,
} from "@ryot-io/contract/oauth";
import { Context, DateTime, Effect, Layer, Option } from "effect";

import { AppConfig } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";

import { oauthPolicy, oauthResourcePolicies } from "./oauth-policy";
import {
	AuthRepository,
	type InternalOAuthClient,
	type InternalOAuthClientResource,
	type InternalOAuthResource,
} from "./repository";

const INTERNAL_OAUTH_RESOURCE_ID = "ryot-api";

export const allowFrontendHttpRedirectUri = (frontendOrigin: string) => (url: URL) =>
	url.origin === frontendOrigin;

export const internalOAuthRecords = (frontendOrigin: string, now: Date, demoEnabled: boolean) => {
	const resources = oauthResourcePolicies(frontendOrigin);
	const webRedirectUris = getWebOAuthRedirectUris(frontendOrigin);
	const webLogoutRedirectUris = getWebOAuthLogoutRedirectUris(frontendOrigin);
	const client = (
		clientId:
			| typeof OAUTH_WEB_CLIENT_ID
			| typeof OAUTH_NATIVE_CLIENT_ID
			| typeof OAUTH_DEMO_WEB_CLIENT_ID
			| typeof OAUTH_IMPERSONATION_WEB_CLIENT_ID
			| typeof OAUTH_BROWSER_EXTENSION_CLIENT_ID
			| typeof OAUTH_IMPERSONATION_NATIVE_CLIENT_ID,
		applicationType: "web" | "native",
		redirectUris: readonly string[],
		postLogoutRedirectUris: readonly string[],
		disabled = false,
	): InternalOAuthClient => ({
		clientId,
		disabled,
		updatedAt: now,
		createdAt: now,
		applicationType,
		requirePKCE: true,
		skipConsent: true,
		clientSecret: null,
		enableEndSession: true,
		responseTypes: ["code"],
		clientCredentialsScopes: [],
		redirectUris: [...redirectUris],
		tokenEndpointAuthMethod: "none",
		id: `internal-oauth-client:${clientId}`,
		scopes: [...oauthPolicy.firstPartyScopes],
		postLogoutRedirectUris: [...postLogoutRedirectUris],
		grantTypes: ["authorization_code", "refresh_token"],
	});
	const webClient = client(OAUTH_WEB_CLIENT_ID, "web", webRedirectUris, webLogoutRedirectUris);
	const demoWebClient = client(
		OAUTH_DEMO_WEB_CLIENT_ID,
		"web",
		webRedirectUris,
		webLogoutRedirectUris,
		!demoEnabled,
	);
	const nativeClient = client(
		OAUTH_NATIVE_CLIENT_ID,
		"native",
		OAUTH_NATIVE_CALLBACK_URIS,
		OAUTH_NATIVE_LOGOUT_CALLBACK_URIS,
	);
	const impersonationWebClient = client(
		OAUTH_IMPERSONATION_WEB_CLIENT_ID,
		"web",
		webRedirectUris,
		webLogoutRedirectUris,
	);
	const impersonationNativeClient = client(
		OAUTH_IMPERSONATION_NATIVE_CLIENT_ID,
		"native",
		OAUTH_NATIVE_CALLBACK_URIS,
		OAUTH_NATIVE_LOGOUT_CALLBACK_URIS,
	);
	const browserExtensionClient: InternalOAuthClient = {
		...client(OAUTH_BROWSER_EXTENSION_CLIENT_ID, "web", OAUTH_BROWSER_EXTENSION_REDIRECT_URIS, []),
		skipConsent: false,
		enableEndSession: false,
		name: "Ryot browser extension",
		scopes: [...OAUTH_BROWSER_EXTENSION_SCOPES],
	};
	const firstPartyClients = [
		webClient,
		nativeClient,
		demoWebClient,
		impersonationWebClient,
		impersonationNativeClient,
	] as const;
	const resource = {
		createdAt: now,
		updatedAt: now,
		disabled: false,
		name: "Ryot API",
		id: INTERNAL_OAUTH_RESOURCE_ID,
		...resources.api,
	} satisfies InternalOAuthResource;
	const mcpResource = {
		...resource,
		id: "ryot-mcp",
		name: "Ryot MCP",
		...resources.mcp,
	} satisfies InternalOAuthResource;
	const browserResource = {
		...resource,
		id: "ryot-browser",
		name: "Ryot browser extension",
		...resources.browser,
	} satisfies InternalOAuthResource;
	const link = ({ clientId }: InternalOAuthClient, resourceId: string) => ({
		clientId,
		resourceId,
		createdAt: now,
		id: `internal-oauth-client-resource:${clientId}`,
	});
	const links: InternalOAuthClientResource[] = [
		...firstPartyClients.map((firstParty) => link(firstParty, resource.identifier)),
		link(browserExtensionClient, browserResource.identifier),
	];
	return {
		links,
		resource,
		resources: [resource, mcpResource, browserResource],
		clients: [...firstPartyClients, browserExtensionClient] as const,
	};
};

export class OAuthProvisioningService extends Context.Service<OAuthProvisioningService>()(
	"@ryot-io/kernel-backend/modules/accounts/auth/oauth-provisioning/OAuthProvisioningService",
	{
		make: Effect.gen(function* () {
			const config = yield* AppConfig;
			const database = yield* DatabaseSession;
			const repository = yield* AuthRepository;
			const provision = Effect.fn("OAuthProvisioningService.provision")(function* () {
				const now = yield* DateTime.nowAsDate;
				const records = internalOAuthRecords(
					config.frontendUrl,
					now,
					Option.isSome(config.users.demoAccountId),
				);
				yield* database.transaction(
					Effect.gen(function* () {
						for (const client of records.clients) {
							yield* repository.upsertInternalOAuthClient(client);
						}
						yield* repository.deleteInternalOAuthClientResources(
							records.clients.map(({ clientId }) => clientId),
						);
						for (const resource of records.resources) {
							yield* repository.upsertInternalOAuthResource(resource);
						}
						for (const link of records.links) {
							yield* repository.upsertInternalOAuthClientResource(link);
						}
					}),
				);
				yield* Effect.logInfo("internal OAuth provisioning complete").pipe(
					Effect.annotateLogs({
						resource: records.resource.identifier,
						issuer: getOAuthIssuer(config.frontendUrl),
						webRedirectUris: records.clients[0].redirectUris,
						nativeRedirectUris: records.clients[1].redirectUris,
					}),
				);
			});
			return { provision };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

export class InternalOAuthProvisioningComplete extends Context.Service<InternalOAuthProvisioningComplete>()(
	"@ryot-io/kernel-backend/modules/accounts/auth/oauth-provisioning/InternalOAuthProvisioningComplete",
	{
		make: Effect.gen(function* () {
			const provisioning = yield* OAuthProvisioningService;
			yield* provisioning.provision();
			return { done: true as const };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
