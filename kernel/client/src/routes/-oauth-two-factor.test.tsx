import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime } from "effect";

import { KernelApiTestLayer } from "#/api/ports.test-layer";
import { PublicApi } from "#/api/public";
import type { HostedAuthService } from "#/modules/auth/hosted-service";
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
	ManagedAssetRouteStubs,
	NotificationChannelRouteStubs,
	PagesApiRouteStubs,
	ProviderAddRouteStubs,
	ServerStub,
	StorageStubLayer,
	theme,
} from "#/routes/-route-fixtures";

const systemConfig = (frontendOrigin: string, localAuthDisabled = false) => ({
	frontendOrigin,
	entitlements: [],
	version: "v1.0.0",
	minimumClientVersion: "1.0.0-0",
	deployment: "self-hosted" as const,
	notifications: { smtpEnabled: false },
	auth: { localAuthDisabled, oidcEnabled: true, signupAllowed: true },
	fileStorage: {
		temporaryUploadProvider: "local" as const,
		preferredPermanentUploadProvider: "local" as const,
	},
});

const mountTwoFactor = (
	path: string,
	hosted: Partial<HostedAuthService["Service"]> = {},
	config = systemConfig(window.location.origin),
) => {
	const calls: string[] = [];
	const oauth = makeOAuthRouteStubs(
		{},
		{
			signOutHosted: Effect.sync(() => {
				calls.push("sign-out");
			}),
			twoFactorSession: Effect.sync(() => {
				calls.push("session");
				return { twoFactorEnabled: false };
			}),
			submitCredentials: (input) =>
				Effect.sync(() => {
					calls.push(`sign-in:${input.mode}:${input.values.email}`);
					return { _tag: "Authenticated" } as const;
				}),
			...hosted,
		},
	);
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(
			ProviderAddRouteStubs,
			ImportsRouteStubs,
			IntegrationRouteStubs,
			NotificationChannelRouteStubs,
			makeAuthStub(),
			InstanceAdminRouteStubs,
			ServerStub,
			ManagedAssetRouteStubs,
			Layer.succeed(PublicApi, {
				checkHealth: () => Effect.void,
				getSystemConfig: () => Effect.succeed(config),
				getServerCompatibility: () => Effect.die("not used"),
			}),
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
	return { calls, router, user: userEvent.setup() };
};

const signIn = (user: ReturnType<typeof userEvent.setup>) =>
	Effect.gen(function* () {
		yield* Effect.promise(() =>
			user.type(screen.getByLabelText("Email address"), "user@ryot.example"),
		);
		yield* Effect.promise(() => user.type(screen.getByLabelText("Password"), "Sup3rSecret"));
		yield* Effect.promise(() => user.click(screen.getByRole("button", { name: "Sign in" })));
	});

describe("Hosted two-factor management", () => {
	it.live(
		"refuses a mismatched frontend origin before sign-in",
		() =>
			Effect.gen(function* () {
				mountTwoFactor("/oauth/two-factor", {}, systemConfig("https://configured.example"));

				yield* Effect.promise(() => screen.findByText("Wrong server address"));
				expect(screen.queryByLabelText("Password")).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"explains that management needs password sign-in",
		() =>
			Effect.gen(function* () {
				mountTwoFactor("/oauth/two-factor", {}, systemConfig(window.location.origin, true));

				yield* Effect.promise(() => screen.findByText("Two-factor authentication unavailable"));
				expect(screen.queryByLabelText("Password")).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"signs out and asks to close the window when opened directly",
		() =>
			Effect.gen(function* () {
				const { user, calls, router } = mountTwoFactor("/oauth/two-factor");

				yield* Effect.promise(() => screen.findByLabelText("Password"));
				yield* signIn(user);
				const done = yield* Effect.promise(() => screen.findByRole("button", { name: "Done" }));
				yield* Effect.promise(() => user.click(done));

				yield* Effect.promise(() =>
					screen.findByText("You can close this window and return to Ryot."),
				);
				expect(calls.at(-1)).toBe("sign-out");
				expect(router.state.location.pathname).toBe("/oauth/two-factor");
			}),
		testTimeout,
	);
});
