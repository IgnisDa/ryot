import { describe, expect } from "bun:test";

import { Capacitor } from "@capacitor/core";
import { minimumClientVersion } from "@ryot-io/contract/modules/system/version";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime } from "effect";

import { KernelApiTestLayer } from "#/api/ports.test-layer";
import { PublicApi } from "#/api/public";
import { createBackInterceptors } from "#/modules/navigation/back-interceptors";
import { pluginBridgeServicesTestLayer } from "#/modules/pages/bridge/services.test-layer";
import { makePluginCatalogEventsTestLayer } from "#/modules/plugins/catalog/events.test-layer";
import { makePluginCatalog } from "#/modules/plugins/catalog/service.test-layer";
import { ClientRelease, ServerService } from "#/modules/server/service";
import { getRouter } from "#/router";
import {
	catalog,
	ClientPageSessionsRouteStubs,
	CustomizeRouteStubs,
	DeviceRouteStubs,
	i18n,
	ImportsRouteStubs,
	InstanceAdminRouteStubs,
	IntegrationRouteStubs,
	makeAuthStub,
	makePublicApiStub,
	makeStorageStubLayer,
	ManagedAssetRouteStubs,
	NavigationRouteStubs,
	NotificationChannelRouteStubs,
	OAuthRouteStubs,
	PagesApiRouteStubs,
	ProviderAddRouteStubs,
	theme,
} from "#/routes/-route-fixtures";

const makeView = (serverVersion: { current: string }, path = "/reset-password") => {
	const checks: string[] = [];
	const serverService = ServerService.layer.pipe(
		Layer.provide(makeStorageStubLayer()),
		Layer.provide(Layer.succeed(ClientRelease, "11.4.0")),
		Layer.provide(
			Layer.succeed(PublicApi, {
				checkHealth: () => Effect.void,
				getSystemConfig: () => Effect.die("not used"),
				getServerCompatibility: () =>
					Effect.sync(() => {
						checks.push(serverVersion.current);
						return {
							version: serverVersion.current,
							minimumClientVersion: minimumClientVersion(serverVersion.current),
						};
					}),
			}),
		),
	);
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(
			ProviderAddRouteStubs,
			ImportsRouteStubs,
			IntegrationRouteStubs,
			NotificationChannelRouteStubs,
			makeAuthStub({ settledSession: () => Effect.die("OAuth guard must not run") }),
			InstanceAdminRouteStubs,
			ManagedAssetRouteStubs,
			makePublicApiStub(),
			KernelApiTestLayer,
			PagesApiRouteStubs,
			ClientPageSessionsRouteStubs,
			makePluginCatalogEventsTestLayer().layer,
			serverService,
			makePluginCatalog(catalog),
			DeviceRouteStubs,
			NavigationRouteStubs,
			CustomizeRouteStubs,
			pluginBridgeServicesTestLayer,
		).pipe(Layer.provideMerge(OAuthRouteStubs), Layer.provideMerge(makeStorageStubLayer())),
	);
	const router = getRouter(
		{ i18n, theme, runtime, backInterceptors: createBackInterceptors() },
		createMemoryHistory({ initialEntries: [path] }),
	);
	render(<RouterProvider router={router} />);
	return { checks, router };
};

const asNative = <A, E>(effect: Effect.Effect<A, E>) => {
	const native = Capacitor.isNativePlatform;
	Capacitor.isNativePlatform = () => true;
	return effect.pipe(Effect.ensuring(Effect.sync(() => (Capacitor.isNativePlatform = native))));
};

describe("update required route", () => {
	it.live(
		"lets a native client through to a compatible server and checks it once",
		() =>
			asNative(
				Effect.gen(function* () {
					const view = makeView({ current: "v11.5.0" });

					yield* Effect.promise(() => screen.findByRole("heading", { name: "Invalid reset link" }));
					yield* Effect.promise(() =>
						view.router.navigate({ to: "/reset-password", search: { token: undefined } }),
					);

					expect(view.router.state.location.pathname).toBe("/reset-password");
					expect(view.checks).toEqual(["v11.5.0"]);
				}),
			),
		testTimeout,
	);

	it.live(
		"asks to update the app when the server's major no longer supports it",
		() =>
			asNative(
				Effect.gen(function* () {
					const view = makeView({ current: "v12.0.0" });

					yield* Effect.promise(() => screen.findByRole("heading", { name: "App update needed" }));
					expect(
						screen.getByText(
							"This server needs a newer version of the app. Update it from your app store.",
						),
					).toBeTruthy();
					expect(view.router.state.location.pathname).toBe("/update-required");
					expect(view.router.state.location.search).toEqual({ redirect: "/reset-password" });
				}),
			),
		testTimeout,
	);

	it.live(
		"asks to update an older server and continues once it is updated",
		() =>
			asNative(
				Effect.gen(function* () {
					const serverVersion = { current: "v11.3.0" };
					const view = makeView(serverVersion);

					yield* Effect.promise(() =>
						screen.findByRole("heading", { name: "Server update needed" }),
					);
					expect(
						screen.getByText(
							"This app needs a server running Ryot 11.4.0 or later. Ask your server administrator to update it.",
						),
					).toBeTruthy();

					serverVersion.current = "v11.4.0";
					yield* Effect.promise(() =>
						userEvent.setup().click(screen.getByRole("button", { name: "Try again" })),
					);
					yield* Effect.promise(() =>
						waitFor(() => expect(view.router.state.location.pathname).toBe("/reset-password")),
					);
					expect(view.checks).toEqual(["v11.3.0", "v11.3.0", "v11.4.0"]);
				}),
			),
		testTimeout,
	);
});
