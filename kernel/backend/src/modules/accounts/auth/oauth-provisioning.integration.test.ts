import { expect } from "bun:test";

import {
	OAUTH_DEMO_WEB_CLIENT_ID,
	OAUTH_NATIVE_CLIENT_ID,
	OAUTH_WEB_CLIENT_ID,
} from "@ryot-io/contract/oauth";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it, layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Option, Ref } from "effect";

import { databaseLayer, makeAppConfigLayer } from "#testing/effect";

import { internalOAuthRecords, makeOAuthProvisioningService } from "./oauth-provisioning";
import {
	AuthRepository,
	type InternalOAuthClient,
	type InternalOAuthClientResource,
	type InternalOAuthResource,
} from "./repository";

const now = new Date("2026-08-31T12:00:00.000Z");

it("provisions the web and native clients as public clients requiring PKCE", () => {
	const { clients } = internalOAuthRecords("https://ryot.example", now, true);
	for (const [clientId, applicationType] of [
		[OAUTH_WEB_CLIENT_ID, "web"],
		[OAUTH_NATIVE_CLIENT_ID, "native"],
	]) {
		expect(clients.find((client) => client.clientId === clientId)).toMatchObject({
			applicationType,
			requirePKCE: true,
			clientSecret: null,
			tokenEndpointAuthMethod: "none",
		});
	}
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
				findCredential: () => Effect.die("unused"),
				replacePassword: () => Effect.die("unused"),
				listUserApiKeys: () => Effect.die("unused"),
				createInvitation: () => Effect.die("unused"),
				invitationExists: () => Effect.die("unused"),
				deleteUserApiKey: () => Effect.die("unused"),
				revokeUserAccess: () => Effect.die("unused"),
				consumeInvitation: () => Effect.die("unused"),
				deleteUserApiKeys: () => Effect.die("unused"),
				releaseNotesState: () => Effect.die("unused"),
				deleteUserPasskeys: () => Effect.die("unused"),
				updateUserDisabled: () => Effect.die("unused"),
				getUserPreferences: () => Effect.die("unused"),
				getPortableProfile: () => Effect.die("unused"),
				setPortableProfile: () => Effect.die("unused"),
				setPluginPublisher: () => Effect.die("unused"),
				lockBootstrapState: () => Effect.die("unused"),
				findPluginPublisher: () => Effect.die("unused"),
				patchUserPreferences: () => Effect.die("unused"),
				dismissGettingStarted: () => Effect.die("unused"),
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
	Effect.Success<typeof makeOAuthProvisioningService>
>()(
	"@ryot-io/kernel-backend/modules/accounts/auth/oauth-provisioning.integration.test/FirstOriginProvisioning",
) {}

class SecondOriginProvisioning extends Context.Service<
	SecondOriginProvisioning,
	Effect.Success<typeof makeOAuthProvisioningService>
>()(
	"@ryot-io/kernel-backend/modules/accounts/auth/oauth-provisioning.integration.test/SecondOriginProvisioning",
) {}

const reprovisioningLayer = Layer.mergeAll(
	Layer.effect(FirstOriginProvisioning, makeOAuthProvisioningService).pipe(
		Layer.provide(
			makeAppConfigLayer({
				frontendUrl: "https://first.example",
				users: { demoAccountId: Option.some("demo-user") },
			}),
		),
	),
	Layer.effect(SecondOriginProvisioning, makeOAuthProvisioningService).pipe(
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
				expect(clients).toHaveLength(6);
				expect(resources).toHaveLength(3);
				expect(yield* repository.links).toHaveLength(6);
				expect(clients.get(OAUTH_WEB_CLIENT_ID)?.redirectUris).toEqual([
					"https://second.example/auth/callback",
				]);
				expect(clients.get(OAUTH_DEMO_WEB_CLIENT_ID)?.disabled).toBe(true);
				expect(resources.get("ryot-api")?.identifier).toBe("https://second.example/api");
			}),
		testTimeout,
	);
});
