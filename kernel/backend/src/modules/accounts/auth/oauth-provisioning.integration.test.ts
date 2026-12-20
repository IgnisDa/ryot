import { expect } from "bun:test";

import {
	OAUTH_DEMO_WEB_CLIENT_ID,
	OAUTH_IMPERSONATION_NATIVE_CLIENT_ID,
	OAUTH_IMPERSONATION_WEB_CLIENT_ID,
	OAUTH_NATIVE_CALLBACK_URIS,
	OAUTH_NATIVE_CLIENT_ID,
	OAUTH_NATIVE_LOGOUT_CALLBACK_URIS,
	OAUTH_SCOPES,
	OAUTH_WEB_CLIENT_ID,
} from "@ryot-io/contract/oauth";
import { objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it, layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Option, Ref } from "effect";

import { databaseLayer, makeAppConfigLayer } from "#testing/effect";

import { internalOAuthRecords, OAuthProvisioningService } from "./oauth-provisioning";
import {
	AuthRepository,
	type InternalOAuthClient,
	type InternalOAuthClientResource,
	type InternalOAuthResource,
} from "./repository";

const now = new Date("2026-08-31T12:00:00.000Z");

it("builds the exact first-party clients and API resource", () => {
	const records = internalOAuthRecords("https://ryot.example", now, true);
	expect(records.clients).toEqual<unknown>([
		objectContaining({
			disabled: false,
			requirePKCE: true,
			skipConsent: true,
			clientSecret: null,
			applicationType: "web",
			enableEndSession: true,
			responseTypes: ["code"],
			scopes: [...OAUTH_SCOPES],
			clientCredentialsScopes: [],
			clientId: OAUTH_WEB_CLIENT_ID,
			tokenEndpointAuthMethod: "none",
			grantTypes: ["authorization_code", "refresh_token"],
			redirectUris: ["https://ryot.example/auth/callback"],
			postLogoutRedirectUris: ["https://ryot.example/auth/logout/callback"],
		}),
		objectContaining({
			applicationType: "native",
			clientId: OAUTH_NATIVE_CLIENT_ID,
			redirectUris: [...OAUTH_NATIVE_CALLBACK_URIS],
			postLogoutRedirectUris: [...OAUTH_NATIVE_LOGOUT_CALLBACK_URIS],
		}),
		objectContaining({
			disabled: false,
			applicationType: "web",
			clientId: OAUTH_DEMO_WEB_CLIENT_ID,
			redirectUris: ["https://ryot.example/auth/callback"],
			postLogoutRedirectUris: ["https://ryot.example/auth/logout/callback"],
		}),
		objectContaining({
			disabled: false,
			requirePKCE: true,
			skipConsent: true,
			clientSecret: null,
			applicationType: "web",
			enableEndSession: true,
			responseTypes: ["code"],
			scopes: [...OAUTH_SCOPES],
			clientCredentialsScopes: [],
			tokenEndpointAuthMethod: "none",
			clientId: OAUTH_IMPERSONATION_WEB_CLIENT_ID,
			grantTypes: ["authorization_code", "refresh_token"],
			redirectUris: ["https://ryot.example/auth/callback"],
			postLogoutRedirectUris: ["https://ryot.example/auth/logout/callback"],
		}),
		objectContaining({
			disabled: false,
			requirePKCE: true,
			skipConsent: true,
			clientSecret: null,
			enableEndSession: true,
			responseTypes: ["code"],
			applicationType: "native",
			scopes: [...OAUTH_SCOPES],
			clientCredentialsScopes: [],
			tokenEndpointAuthMethod: "none",
			redirectUris: [...OAUTH_NATIVE_CALLBACK_URIS],
			clientId: OAUTH_IMPERSONATION_NATIVE_CLIENT_ID,
			grantTypes: ["authorization_code", "refresh_token"],
			postLogoutRedirectUris: [...OAUTH_NATIVE_LOGOUT_CALLBACK_URIS],
		}),
	]);
	expect(records.resource).toEqual({
		id: "ryot-api",
		createdAt: now,
		updatedAt: now,
		disabled: false,
		name: "Ryot API",
		accessTokenTtl: 900,
		refreshTokenTtl: 2_592_000,
		identifier: "https://ryot.example/api",
		allowedScopes: [
			"openid",
			"profile",
			"email",
			"offline_access",
			"ryot:read",
			"ryot:write",
			"ryot:write:unattended",
		],
	});
	expect(records.mcpResource).toEqual({
		...records.resource,
		id: "ryot-mcp",
		name: "Ryot MCP",
		identifier: "https://ryot.example/api/mcp",
		allowedScopes: [
			"openid",
			"profile",
			"email",
			"offline_access",
			"ryot:read",
			"ryot:write",
			"ryot:write:unattended",
		],
	});

	expect(records.links).toEqual([
		{
			createdAt: now,
			clientId: OAUTH_WEB_CLIENT_ID,
			resourceId: "https://ryot.example/api",
			id: `internal-oauth-client-resource:${OAUTH_WEB_CLIENT_ID}`,
		},
		{
			createdAt: now,
			clientId: OAUTH_NATIVE_CLIENT_ID,
			resourceId: "https://ryot.example/api",
			id: `internal-oauth-client-resource:${OAUTH_NATIVE_CLIENT_ID}`,
		},
		{
			createdAt: now,
			clientId: OAUTH_DEMO_WEB_CLIENT_ID,
			resourceId: "https://ryot.example/api",
			id: `internal-oauth-client-resource:${OAUTH_DEMO_WEB_CLIENT_ID}`,
		},
		{
			createdAt: now,
			resourceId: "https://ryot.example/api",
			clientId: OAUTH_IMPERSONATION_WEB_CLIENT_ID,
			id: `internal-oauth-client-resource:${OAUTH_IMPERSONATION_WEB_CLIENT_ID}`,
		},
		{
			createdAt: now,
			resourceId: "https://ryot.example/api",
			clientId: OAUTH_IMPERSONATION_NATIVE_CLIENT_ID,
			id: `internal-oauth-client-resource:${OAUTH_IMPERSONATION_NATIVE_CLIENT_ID}`,
		},
	]);
});

it("disables the demo web client when no demo account is configured", () => {
	const records = internalOAuthRecords("https://ryot.example", now, false);
	expect(
		records.clients.find(({ clientId }) => clientId === OAUTH_DEMO_WEB_CLIENT_ID),
	).toEqual<unknown>(
		objectContaining({
			disabled: true,
			requirePKCE: true,
			skipConsent: true,
			clientSecret: null,
			applicationType: "web",
			grantTypes: ["authorization_code", "refresh_token"],
			redirectUris: ["https://ryot.example/auth/callback"],
			postLogoutRedirectUris: ["https://ryot.example/auth/logout/callback"],
		}),
	);
});

class FakeAuthRepository extends Context.Service<
	FakeAuthRepository,
	{
		readonly clients: Effect.Effect<ReadonlyMap<string, InternalOAuthClient>>;
		readonly resources: Effect.Effect<ReadonlyMap<string, InternalOAuthResource>>;
		readonly links: Effect.Effect<ReadonlyMap<string, InternalOAuthClientResource>>;
	}
>()(
	"@ryot-io/kernel-backend/modules/accounts/auth/oauth-provisioning.integration.test/FakeAuthRepository",
) {}

const fakeAuthRepositoryLayer = Layer.effectContext(
	Effect.gen(function* () {
		const clients = yield* Ref.make<ReadonlyMap<string, InternalOAuthClient>>(new Map());
		const resources = yield* Ref.make<ReadonlyMap<string, InternalOAuthResource>>(new Map());
		const links = yield* Ref.make<ReadonlyMap<string, InternalOAuthClientResource>>(new Map());
		return Context.make(
			AuthRepository,
			AuthRepository.of({
				writableApp: () => Effect.die("unused"),
				findSession: () => Effect.die("unused"),
				findUserById: () => Effect.die("unused"),
				listUserApiKeys: () => Effect.die("unused"),
				deleteUserApiKey: () => Effect.die("unused"),
				deleteUserApiKeys: () => Effect.die("unused"),
				releaseNotesState: () => Effect.die("unused"),
				deleteUserPasskeys: () => Effect.die("unused"),
				deleteUserSessions: () => Effect.die("unused"),
				updateUserDisabled: () => Effect.die("unused"),
				getUserPreferences: () => Effect.die("unused"),
				getPortableProfile: () => Effect.die("unused"),
				setPortableProfile: () => Effect.die("unused"),
				setPluginPublisher: () => Effect.die("unused"),
				lockBootstrapState: () => Effect.die("unused"),
				findPluginPublisher: () => Effect.die("unused"),
				patchUserPreferences: () => Effect.die("unused"),
				createProvisionedUser: () => Effect.die("unused"),
				markBootstrapComplete: () => Effect.die("unused"),
				revokeUserOAuthTokens: () => Effect.die("unused"),
				revokeUserOAuthConsent: () => Effect.die("unused"),
				listIncompleteBootstraps: () => Effect.die("unused"),
				revokeSessionOAuthTokens: () => Effect.die("unused"),
				initializeInterfaceLocale: () => Effect.die("unused"),
				setReleaseNotesSeenVersion: () => Effect.die("unused"),
				revokeUserPasswordResetLinks: () => Effect.die("unused"),
				upsertInternalOAuthClient: (client) =>
					Ref.update(clients, (all) => new Map(all).set(client.clientId, client)),
				upsertInternalOAuthResource: (resource) =>
					Ref.update(resources, (all) => new Map(all).set(resource.id, resource)),
				upsertInternalOAuthClientResource: (link) =>
					Ref.update(links, (all) => new Map(all).set(`${link.clientId}:${link.resourceId}`, link)),
				deleteInternalOAuthClientResources: (clientIds) =>
					Ref.update(
						links,
						(all) => new Map([...all].filter(([, link]) => !clientIds.includes(link.clientId))),
					),
			}),
		).pipe(
			Context.add(FakeAuthRepository, {
				links: Ref.get(links),
				clients: Ref.get(clients),
				resources: Ref.get(resources),
			}),
		);
	}),
);

class FirstOriginProvisioning extends Context.Service<
	FirstOriginProvisioning,
	OAuthProvisioningService["Service"]
>()(
	"@ryot-io/kernel-backend/modules/accounts/auth/oauth-provisioning.integration.test/FirstOriginProvisioning",
) {}

class SecondOriginProvisioning extends Context.Service<
	SecondOriginProvisioning,
	OAuthProvisioningService["Service"]
>()(
	"@ryot-io/kernel-backend/modules/accounts/auth/oauth-provisioning.integration.test/SecondOriginProvisioning",
) {}

const reprovisioningLayer = Layer.mergeAll(
	Layer.effect(FirstOriginProvisioning, OAuthProvisioningService.make).pipe(
		Layer.provide(
			makeAppConfigLayer({
				frontendUrl: "https://first.example",
				users: { demoAccountId: Option.some("demo-user") },
			}),
		),
	),
	Layer.effect(SecondOriginProvisioning, OAuthProvisioningService.make).pipe(
		Layer.provide(
			makeAppConfigLayer({
				frontendUrl: "https://second.example",
				users: { demoAccountId: Option.none() },
			}),
		),
	),
).pipe(Layer.provideMerge(Layer.merge(databaseLayer, fakeAuthRepositoryLayer)));

layer(reprovisioningLayer)((test) => {
	test.effect(
		"reprovisions the same records and updates origin-owned values",
		() =>
			Effect.gen(function* () {
				const repository = yield* FakeAuthRepository;
				const first = yield* FirstOriginProvisioning;
				const second = yield* SecondOriginProvisioning;
				yield* first.provision();
				expect((yield* repository.clients).get(OAUTH_DEMO_WEB_CLIENT_ID)?.disabled).toBe(false);
				yield* first.provision();
				yield* second.provision();
				const clients = yield* repository.clients;
				const resources = yield* repository.resources;
				expect(clients).toHaveLength(5);
				expect(resources).toHaveLength(2);
				expect(yield* repository.links).toHaveLength(5);
				expect(clients.get(OAUTH_WEB_CLIENT_ID)?.redirectUris).toEqual([
					"https://second.example/auth/callback",
				]);
				expect(clients.get(OAUTH_NATIVE_CLIENT_ID)?.redirectUris).toEqual([
					...OAUTH_NATIVE_CALLBACK_URIS,
				]);
				expect(clients.get(OAUTH_IMPERSONATION_WEB_CLIENT_ID)).toEqual<unknown>(
					objectContaining({
						requirePKCE: true,
						skipConsent: true,
						scopes: [...OAUTH_SCOPES],
						redirectUris: ["https://second.example/auth/callback"],
						postLogoutRedirectUris: ["https://second.example/auth/logout/callback"],
					}),
				);
				expect(clients.get(OAUTH_IMPERSONATION_NATIVE_CLIENT_ID)).toEqual<unknown>(
					objectContaining({
						requirePKCE: true,
						skipConsent: true,
						scopes: [...OAUTH_SCOPES],
						redirectUris: [...OAUTH_NATIVE_CALLBACK_URIS],
						postLogoutRedirectUris: [...OAUTH_NATIVE_LOGOUT_CALLBACK_URIS],
					}),
				);
				expect(clients.get(OAUTH_DEMO_WEB_CLIENT_ID)?.disabled).toBe(true);
				expect(resources.get("ryot-api")?.identifier).toBe("https://second.example/api");
			}),
		testTimeout,
	);
});
