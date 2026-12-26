import { expect } from "bun:test";

import { AuthMiddleware } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { UserId } from "@ryot-io/contract/schema/brands";
import { EntitlementRequired, entitlementRequired } from "@ryot-io/contract/schema/entitlement";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";
import { HttpClientRequest, HttpRouter, HttpServer } from "effect/http";
import { HttpApiMiddleware, HttpApiTest } from "effect/http-api";

import { makeAuthMiddleware } from "#modules/accounts/auth/service";
import { rejectingOtherMiddleware } from "#testing/route-middleware";

import { AssistantProviderConfiguration } from "./provider-configuration";
import { AssistantRoutesLive } from "./routes";
import { AssistantService } from "./service";

const user = {
	image: null,
	name: "User",
	id: UserId.make("user-1"),
	email: "user@example.com",
	accountUserId: UserId.make("user-1"),
	preferences: {
		weekStart: null,
		interfaceLocale: null,
		contentLanguage: null,
		reportingTimeZone: UTC,
		disableIntegrations: false,
		ratingScale: "hundred" as const,
	},
};

const client = HttpApiTest.groups(RyotHttpApi, ["assistant"]);

const auth = makeAuthMiddleware(
	{
		apiKeyUser: () => Effect.die("unused"),
		oauthUser: () =>
			Effect.succeed({
				user,
				authorization: {
					userId: user.id,
					accessClass: "standard" as const,
					writeAccess: "unattended" as const,
					credential: { clientId: "ryot-web", kind: "oauth" as const },
				},
			}),
	},
	{ isActive: () => Effect.succeed(false) },
);

const servicesLayer = Layer.mergeAll(
	Layer.succeed(
		AssistantService,
		AssistantService.of({
			decide: () => Effect.die("unused"),
			answer: () => Effect.die("unused"),
			recover: () => Effect.die("unused"),
			interrupt: () => Effect.die("unused"),
			settleInterrupted: () => Effect.die("unused"),
			deleteConversation: () => Effect.die("unused"),
			renameConversation: () => Effect.die("unused"),
			submit: () => Effect.fail(entitlementRequired("pro")),
		}),
	),
	Layer.succeed(
		AssistantProviderConfiguration,
		AssistantProviderConfiguration.of({
			admit: () => Effect.die("unused"),
			remove: () => Effect.die("unused"),
			revoke: () => Effect.die("unused"),
			metadata: () => Effect.die("unused"),
			effective: () => Effect.die("unused"),
			configure: () => Effect.die("unused"),
			authorized: () => Effect.die("unused"),
			invalidateDefaults: () => Effect.die("unused"),
		}),
	),
);

const routesLayer = Layer.mergeAll(
	AssistantRoutesLive,
	HttpServer.layerServices,
	rejectingOtherMiddleware,
	HttpApiMiddleware.layerClient(AuthMiddleware, ({ next, request }) =>
		next(HttpClientRequest.bearerToken(request, "user")),
	),
).pipe(
	Layer.provideMerge(servicesLayer),
	HttpRouter.provideRequest(servicesLayer),
	Layer.provideMerge(Layer.succeed(AuthMiddleware, auth)),
);

layer(routesLayer)((test) => {
	test.effect(
		"refuses a turn without Pro as a missing entitlement",
		() =>
			Effect.gen(function* () {
				const api = yield* client;
				const refused = yield* Effect.flip(
					api.assistant.submit({ payload: { text: "Summarize", requestId: "lapsed" } }),
				);
				expect(refused).toBeInstanceOf(EntitlementRequired);
				expect(refused).toMatchObject({ reason: entitlementRequired("pro").reason });
			}),
		testTimeout,
	);
});
