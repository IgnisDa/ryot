import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime } from "effect";

import type { ServerOrigin } from "#/api/origin";
import { KernelApiTestLayer } from "#/api/ports.test-layer";
import type { OAuthLaunchPlan } from "#/modules/auth/oauth-launcher";
import { makePendingAuthorization } from "#/modules/auth/oauth-storage.test-support";
import { createBackInterceptors } from "#/modules/navigation/back-interceptors";
import { pluginBridgeServicesTestLayer } from "#/modules/pages/bridge/services.test-layer";
import { makePluginCatalogEventsTestLayer } from "#/modules/plugins/catalog/events.test-layer";
import { makePluginCatalog } from "#/modules/plugins/catalog/service.test-layer";
import { getRouter } from "#/router";
import {
	ApplicationRouteStubs,
	catalog,
	ClientPageSessionsRouteStubs,
	DeviceRouteStubs,
	i18n,
	ImportsRouteStubs,
	InstanceAdminRouteStubs,
	IntegrationRouteStubs,
	makeAuthStub,
	makeOAuthRouteStubs,
	makePublicApiStub,
	ManagedAssetRouteStubs,
	NotificationChannelRouteStubs,
	PagesApiRouteStubs,
	ProviderAddRouteStubs,
	server,
	ServerStub,
	StorageStubLayer,
	theme,
	unauthenticated,
} from "#/routes/-route-fixtures";

const makePlan = (nativeApplicationId: OAuthLaunchPlan["client"]["nativeApplicationId"]) => {
	const callbackUri = nativeApplicationId
		? `${nativeApplicationId}:/auth/callback`
		: `${server}/auth/callback`;
	const clientId = nativeApplicationId ? "ryot-native" : "ryot-web";
	return {
		codeChallenge: "challenge",
		authorizationUrl: `${server}/api/auth/oauth2/authorize`,
		pending: makePendingAuthorization(server, { clientId, redirectUri: callbackUri }),
		client: {
			clientId,
			callbackUri,
			nativeApplicationId,
			logoutUri: `${server}/auth/logout/callback`,
		},
	} satisfies OAuthLaunchPlan;
};

const mountAuth = (plan: OAuthLaunchPlan, path = "/auth") => {
	const launched: OAuthLaunchPlan[] = [];
	const changedServers: (null | ServerOrigin)[] = [];
	const oauth = makeOAuthRouteStubs(
		{},
		{},
		{ isNative: plan.client.nativeApplicationId !== null },
		{
			launch: (target) => Effect.sync(() => launched.push(target)),
			prepare: () => Effect.succeed({ plan, _tag: "Ready" } as const),
		},
	);
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(
			ProviderAddRouteStubs,
			ImportsRouteStubs,
			IntegrationRouteStubs,
			NotificationChannelRouteStubs,
			makeAuthStub(
				{ changeServer: (origin) => Effect.sync(() => changedServers.push(origin)) },
				unauthenticated,
			),
			InstanceAdminRouteStubs,
			ServerStub,
			ManagedAssetRouteStubs,
			makePublicApiStub(),
			makePluginCatalog(catalog),
			DeviceRouteStubs,
			pluginBridgeServicesTestLayer,
			makePluginCatalogEventsTestLayer().layer,
			KernelApiTestLayer,
			ApplicationRouteStubs,
			PagesApiRouteStubs,
			ClientPageSessionsRouteStubs,
		).pipe(Layer.provideMerge(oauth), Layer.provideMerge(StorageStubLayer)),
	);
	const router = getRouter(
		{ i18n, theme, runtime, backInterceptors: createBackInterceptors() },
		createMemoryHistory({ initialEntries: [path] }),
	);
	render(<RouterProvider router={router} />);
	return { router, launched, changedServers };
};

describe("OAuth launch", () => {
	it.live(
		"opens web sign-in and preserves the requested protected page",
		() =>
			Effect.gen(function* () {
				const plan = makePlan(null);
				const mounted = mountAuth(plan, "/settings/account");

				yield* Effect.promise(() => screen.findByRole("heading", { name: "Opening sign-in" }));
				yield* Effect.promise(() => waitFor(() => expect(mounted.launched).toEqual([plan])));
				expect(mounted.router.state.location.search).toMatchObject({
					redirect: "/settings/account",
				});
				expect(screen.queryByRole("button", { name: "Change server" })).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"waits for a native tap before opening sign-in",
		() =>
			Effect.gen(function* () {
				const plan = makePlan("io.ryot.app.dev");
				const mounted = mountAuth(plan);

				yield* Effect.promise(() => screen.findByRole("heading", { name: "Sign in to Ryot" }));
				expect(screen.getByText("Continue with ryot.example.")).not.toBeNull();
				expect(mounted.launched).toEqual([]);

				fireEvent.click(screen.getByRole("button", { name: "Continue to sign in" }));
				yield* Effect.promise(() => waitFor(() => expect(mounted.launched).toEqual([plan])));
			}),
		testTimeout,
	);

	it.live(
		"lets a native user change server before signing in",
		() =>
			Effect.gen(function* () {
				const mounted = mountAuth(makePlan("io.ryot.app.dev"));

				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Change server" })),
				);
				yield* Effect.promise(() =>
					waitFor(() => expect(mounted.changedServers).toEqual([server])),
				);
				expect(mounted.launched).toEqual([]);
			}),
		testTimeout,
	);
});
