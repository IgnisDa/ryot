import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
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
	catalog,
	ClientPageSessionsRouteStubs,
	CustomizeRouteStubs,
	DeviceRouteStubs,
	i18n,
	ImportsRouteStubs,
	InstanceAdminRouteStubs,
	IntegrationRouteStubs,
	makeAuthStub,
	makeOAuthRouteStubs,
	makeStorageStubLayer,
	ManagedAssetRouteStubs,
	NavigationRouteStubs,
	NotificationChannelRouteStubs,
	PagesApiRouteStubs,
	ProviderAddRouteStubs,
	ServerStub,
	signedOAuthQuery,
	theme,
} from "#/routes/-route-fixtures";

const systemConfig = (frontendOrigin: string, localAuthDisabled = false) => ({
	analytics: {},
	frontendOrigin,
	entitlements: [],
	version: "v1.0.0",
	minimumClientVersion: "1.0.0-0",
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
			NavigationRouteStubs,
			CustomizeRouteStubs,
			pluginBridgeServicesTestLayer,
			makePluginCatalogEventsTestLayer().layer,
			KernelApiTestLayer,
			PagesApiRouteStubs,
			ClientPageSessionsRouteStubs,
		).pipe(Layer.provideMerge(oauth), Layer.provideMerge(makeStorageStubLayer())),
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
		"requires a fresh sign-in and reuses its password for setup",
		() =>
			Effect.gen(function* () {
				const enabled: string[] = [];
				const { user, calls } = mountTwoFactor("/oauth/two-factor", {
					enableTwoFactor: (password) =>
						Effect.sync(() => {
							enabled.push(password);
							return {
								backupCodes: [],
								secret: "JBSWY3DPEHPK3PXP",
								totpURI: "otpauth://totp/Ryot?secret=JBSWY3DPEHPK3PXP",
							};
						}),
				});

				yield* Effect.promise(() => screen.findByRole("heading", { name: "Welcome back" }));
				expect(screen.queryByRole("group", { name: "Authentication mode" })).toBeNull();
				yield* signIn(user);

				const setup = yield* Effect.promise(() =>
					screen.findByRole("button", { name: "Set up authenticator app" }),
				);
				expect(calls).toEqual(["sign-in:login:user@ryot.example", "session"]);
				expect(screen.queryByLabelText("Password")).toBeNull();
				yield* Effect.promise(() => user.click(setup));
				yield* Effect.promise(() => screen.findByLabelText("Authenticator code"));
				expect(enabled).toEqual(["Sup3rSecret"]);
			}),
		testTimeout,
	);

	it.live(
		"completes the two-factor challenge before showing the enabled actions",
		() =>
			Effect.gen(function* () {
				const verified: string[] = [];
				const queries: string[] = [];
				const { user } = mountTwoFactor(`/oauth/two-factor?${signedOAuthQuery}`, {
					twoFactorSession: Effect.succeed({ twoFactorEnabled: true }),
					verifyTwoFactor: (method, code, oauthQuery) =>
						Effect.sync(() => {
							verified.push(`${method}:${code}`);
							queries.push(oauthQuery);
						}),
					submitCredentials: ({ oauthQuery }) =>
						Effect.sync(() => {
							queries.push(oauthQuery);
							return { _tag: "TwoFactor", methods: ["totp", "backupCode"] } as const;
						}),
				});

				yield* Effect.promise(() => screen.findByLabelText("Password"));
				yield* signIn(user);
				const code = yield* Effect.promise(() => screen.findByLabelText("Authenticator code"));
				yield* Effect.promise(() => user.type(code, "123456"));
				yield* Effect.promise(() => user.click(screen.getByRole("button", { name: "Verify" })));

				yield* Effect.promise(() =>
					screen.findByRole("button", { name: "Turn off two-factor authentication" }),
				);
				expect(screen.getByRole("button", { name: "Generate new backup codes" })).not.toBeNull();
				expect(verified).toEqual(["totp:123456"]);
				expect(queries).toEqual([signedOAuthQuery, signedOAuthQuery]);
			}),
		testTimeout,
	);

	it.live(
		"signs out and returns to account settings when opened from settings",
		() =>
			Effect.gen(function* () {
				const { user, calls, router } = mountTwoFactor("/oauth/two-factor?from=settings");

				yield* Effect.promise(() => screen.findByLabelText("Password"));
				yield* signIn(user);
				const done = yield* Effect.promise(() => screen.findByRole("button", { name: "Done" }));
				yield* Effect.promise(() => user.click(done));

				yield* Effect.promise(() =>
					waitFor(() => expect(router.state.location.pathname).toBe("/settings/account")),
				);
				expect(calls.at(-1)).toBe("sign-out");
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
