import { describe, expect } from "bun:test";

import type { TwoFactorStatus } from "@ryot-io/contract/modules/account/schemas";
import type { UserPreferencesPatch } from "@ryot-io/contract/schema/user-preferences";
import { testFormatters } from "@ryot-io/kernel-messages/testing";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Clock, DateTime, Deferred, Effect, Layer, ManagedRuntime } from "effect";

import type { AccountApi } from "#/api/account";
import { AuthenticatedApiError } from "#/api/authenticated";
import { KernelApiTestLayer, makeEntityWatchService, makeRyotQLApi } from "#/api/ports.test-layer";
import { PublicApi, PublicApiError } from "#/api/public";
import type { RyotQLApi } from "#/api/ryotql";
import { makeAuthorizationState } from "#/modules/auth/authorization";
import type { AuthService, SettledAuthSession } from "#/modules/auth/service";
import { testMessageCatalog } from "#/modules/i18n/provider.test-support";
import { createBackInterceptors } from "#/modules/navigation/back-interceptors";
import { pluginBridgeServicesTestLayer } from "#/modules/pages/bridge/services.test-layer";
import { makePluginCatalogEventsTestLayer } from "#/modules/plugins/catalog/events.test-layer";
import { makePluginCatalog } from "#/modules/plugins/catalog/service.test-layer";
import { createPluginPermissions, devicePermissionKey } from "#/persistence/plugin-permissions";
import { ClientStorage } from "#/persistence/storage";
import { getRouter } from "#/router";
import {
	ApplicationRouteStubs,
	authenticated,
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
	makeStorageStub,
	makeUserSettingsStub,
	ManagedAssetRouteStubs,
	NotificationChannelRouteStubs,
	OAuthRouteStubs,
	PagesApiRouteStubs,
	pluginMessages,
	ProviderAddRouteStubs,
	server,
	ServerStub,
	stubDesktopMatchMedia,
	theme,
	unauthenticated,
	userSettings,
} from "#/routes/-route-fixtures";

const AuthStub = makeAuthStub();

const settingsSection = (title: string) =>
	Effect.promise(() => screen.findByRole("heading", { name: title })).pipe(
		Effect.map((heading) => {
			const section = heading.closest("section");
			if (section === null) {
				throw new Error(`${title} heading must be inside a section`);
			}
			return section;
		}),
	);

const makeUserSettingsQueries = (
	get: () => typeof userSettings = () => userSettings,
	getTwoFactorStatus: () => TwoFactorStatus = () => ({ enabled: false, available: false }),
	getPasskeyCount: () => number = () => 0,
) =>
	makeRyotQLApi({
		execute: (_scope, request) => {
			if (!("user" in bindTestRequest(request.payload).queries)) {
				return Effect.die("Unexpected RyotQL document");
			}
			const userQuery = bindTestRequest(request.payload).queries.user;
			const selects = (key: string) =>
				userQuery.output.type === "rows" &&
				userQuery.output.fields.some((field) => "key" in field && field.key === key);
			return Effect.try({
				catch: (cause) => new AuthenticatedApiError({ cause }),
				try: () => {
					if (selects("status")) {
						return { status: getTwoFactorStatus() };
					}
					return selects("count") ? { count: getPasskeyCount() } : get();
				},
			}).pipe(
				Effect.map((user) => ({
					data: {
						user: {
							items: [user],
							type: "rows" as const,
							pageInfo: { limit: 1, hasMore: false, nextCursor: null },
						},
					},
				})),
			);
		},
	});

const mountView = (
	initialEntry: string | string[],
	entries: PluginClientCatalog = catalog,
	authLayer: Layer.Layer<AuthService> = AuthStub,
	publicLayer = makePublicApiStub(),
	storage: ClientStorage["Service"] = makeStorageStub(),
	userSettingsLayer: Layer.Layer<AccountApi> = makeUserSettingsStub(),
	oauthLayer = OAuthRouteStubs,
	settingsQueries: Layer.Layer<RyotQLApi> = makeUserSettingsQueries(),
) => {
	const events = makePluginCatalogEventsTestLayer();
	const interestEvents: string[] = [];
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(
			ProviderAddRouteStubs,
			ImportsRouteStubs,
			IntegrationRouteStubs,
			NotificationChannelRouteStubs,
			NotificationChannelRouteStubs,
			authLayer,
			InstanceAdminRouteStubs,
			ServerStub,
			ManagedAssetRouteStubs,
			publicLayer,
			KernelApiTestLayer,
			pluginMessages(testMessageCatalog("Journal")),
			PagesApiRouteStubs,
			ClientPageSessionsRouteStubs,
			makeEntityWatchService({
				reconnect: () => {
					interestEvents.push("reconnect");
				},
				acquire: () => {
					interestEvents.push("acquire");
					return () => {
						interestEvents.push("release");
					};
				},
			}),
			userSettingsLayer,
			settingsQueries,
			events.layer,
			makePluginCatalog(entries),
			DeviceRouteStubs,
			ApplicationRouteStubs,
			pluginBridgeServicesTestLayer,
		).pipe(
			Layer.provideMerge(oauthLayer),
			Layer.provideMerge(Layer.succeed(ClientStorage, storage)),
		),
	);
	const initialEntries = typeof initialEntry === "string" ? [initialEntry] : initialEntry;
	const router = getRouter(
		{ i18n, theme, runtime, backInterceptors: createBackInterceptors() },
		createMemoryHistory({ initialEntries }),
	);
	const view = render(<RouterProvider router={router} />);
	return { ...view, router, runtime, interestEvents };
};

const mountImpersonationView = (
	expiresAt: number,
	signOut: AuthService["Service"]["signOut"],
	clears: string[],
) =>
	mountView(
		"/settings/account",
		catalog,
		makeAuthStub(
			{ signOut, clearSession: (origin) => Effect.sync(() => clears.push(origin)) },
			{ ...authenticated, impersonation: { expiresAt } },
		),
	);

const chooseOption = (name: string) => {
	const option = screen.getByRole("option", { name });
	fireEvent.pointerDown(option, { pointerType: "mouse" });
	fireEvent.click(option);
};

describe("authenticated route gate", () => {
	it.live(
		"releases the committed authenticated layout when logout redirects to auth",
		() =>
			Effect.gen(function* () {
				let session: SettledAuthSession = authenticated;
				const view = mountView(
					"/settings",
					undefined,
					makeAuthStub({ settledSession: () => Effect.sync(() => session) }),
				);
				yield* Effect.gen(function* () {
					yield* Effect.promise(() => screen.findByRole("heading", { level: 1, name: "Settings" }));
					expect(view.interestEvents).toEqual(["acquire"]);
					session = { ...authenticated, user: { ...authenticated.user, name: "Updated profile" } };
					yield* Effect.promise(() => view.router.invalidate());
					expect(view.interestEvents).toEqual(["acquire"]);
					session = unauthenticated;
					yield* Effect.promise(() => view.router.invalidate());
					yield* Effect.promise(() =>
						waitFor(() => expect(view.router.state.location.pathname).toBe("/auth")),
					);
					yield* Effect.promise(() =>
						waitFor(() => expect(view.interestEvents).toEqual(["acquire", "release"])),
					);
					view.unmount();
				}).pipe(Effect.ensuring(view.runtime.disposeEffect));
			}),
		testTimeout,
	);
	it.live(
		"owns one interest session across loader revalidation and releases it on unmount",
		() =>
			Effect.gen(function* () {
				const view = mountView("/settings");
				yield* Effect.promise(() => screen.findByRole("heading", { level: 1, name: "Settings" }));
				expect(view.interestEvents).toEqual(["acquire"]);
				yield* Effect.promise(() => view.router.invalidate());
				expect(view.interestEvents).toEqual(["acquire"]);
				view.unmount();
				yield* Effect.promise(() =>
					waitFor(() => expect(view.interestEvents).toEqual(["acquire", "release"])),
				);
			}),
		testTimeout,
	);
	it.live.each([
		"/",
		"/p/test/plugin-1",
		"/settings",
		"/settings/preferences",
		"/settings/account",
	])(
		"redirects an unauthenticated visitor from %s to /auth",
		(path) =>
			Effect.gen(function* () {
				const view = mountView(path, undefined, makeAuthStub({}, unauthenticated));
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/auth")),
				);
				expect(view.router.state.location.search.redirect).toBe(path);
			}),
		testTimeout,
	);
});

describe("settings navigation", () => {
	it.live(
		"shows the impersonated identity and stops through OAuth sign-out",
		() =>
			Effect.gen(function* () {
				const signOuts: string[] = [];
				const clears: string[] = [];
				const expiresAt = (yield* Clock.currentTimeMillis) + 60 * 60 * 1000;
				mountImpersonationView(
					expiresAt,
					(origin) => Effect.sync(() => signOuts.push(origin)).pipe(Effect.as(true)),
					clears,
				);
				const banner = yield* Effect.promise(() => screen.findByTestId("impersonation-banner"));

				expect(banner.textContent).toContain("Test User");
				expect(banner.textContent).toContain("user@ryot.example");
				expect(banner.textContent).toContain(
					testFormatters
						.dateTime({ timeStyle: "short", dateStyle: "medium" })
						.format(DateTime.toDate(DateTime.makeUnsafe(expiresAt))),
				);
				fireEvent.click(screen.getByRole("button", { name: "Stop impersonating" }));
				yield* Effect.promise(() => waitFor(() => expect(signOuts).toEqual([server])));
				expect(clears).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"keeps the banner and reports when the server sign-out page cannot open",
		() =>
			Effect.gen(function* () {
				const clears: string[] = [];
				const expiresAt = (yield* Clock.currentTimeMillis) + 60 * 60 * 1000;
				mountImpersonationView(expiresAt, () => Effect.succeed(false), clears);
				yield* Effect.promise(() => screen.findByTestId("impersonation-banner"));

				fireEvent.click(screen.getByRole("button", { name: "Stop impersonating" }));
				const error = yield* Effect.promise(() => screen.findByRole("alert"));
				expect(error.textContent).toBe("Couldn't open the server's sign-out page. Try again.");
				expect(screen.getByTestId("impersonation-banner")).toBeTruthy();
				expect(clears).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"marks the active section on the desktop settings sidebar",
		() =>
			Effect.gen(function* () {
				const view = mountView("/settings/preferences");
				const sidebar = yield* Effect.promise(() => screen.findByTestId("settings-sidebar"));
				const preferences = within(sidebar).getByRole("link", { name: "Preferences" });
				const account = within(sidebar).getByRole("link", { name: "Account" });

				expect(preferences.getAttribute("aria-current")).toBe("page");
				expect(preferences.getAttribute("class")).toContain("bg-nav-indicator");
				expect(account.getAttribute("aria-current")).toBeNull();

				yield* Effect.promise(() => view.router.navigate({ href: "/settings/account" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/settings/account")),
				);
				const accountAfterNavigate = within(screen.getByTestId("settings-sidebar")).getByRole(
					"link",
					{ name: "Account" },
				);
				expect(accountAfterNavigate.getAttribute("aria-current")).toBe("page");
				expect(accountAfterNavigate.getAttribute("class")).toContain("bg-nav-indicator");
			}),
		testTimeout,
	);

	it.live(
		"groups the sections with server-wide sections last",
		() =>
			Effect.gen(function* () {
				mountView("/settings/preferences");
				const sidebar = yield* Effect.promise(() => screen.findByTestId("settings-sidebar"));
				const labels = (group: string) =>
					within(within(sidebar).getByRole("group", { name: group }))
						.getAllByRole("link")
						.map((link) => link.textContent);

				expect(labels("You")).toEqual([
					"Preferences",
					"Plugin preferences",
					"Plugins",
					"Account",
					"Reminders",
					"Hidden titles",
				]);
				expect(labels("Server")).toEqual(["Administration", "What's new"]);
			}),
		testTimeout,
	);

	it.live(
		"navigates with replace when selecting a section from the desktop sidebar",
		() =>
			Effect.gen(function* () {
				const view = mountView(["/p/test/plugin-1", "/settings/preferences"]);
				const sidebar = yield* Effect.promise(() => screen.findByTestId("settings-sidebar"));

				fireEvent.click(within(sidebar).getByRole("link", { name: "Account" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/settings/account")),
				);

				view.router.history.back();
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/p/test/plugin-1")),
				);
			}),
		testTimeout,
	);

	it.live(
		"keeps an unmatched settings path inside the settings layout",
		() =>
			Effect.gen(function* () {
				const view = mountView("/settings/account/security");
				const sidebar = yield* Effect.promise(() => screen.findByTestId("settings-sidebar"));

				expect(view.router.state.location.pathname).toBe("/settings/account/security");
				expect(screen.getByRole("status").textContent).toBe("This page doesn't exist.");
				expect(screen.queryByTitle("fixture plugin")).toBeNull();
				expect(
					within(sidebar).getByRole("link", { name: "Account" }).getAttribute("aria-current"),
				).toBe("page");
			}),
		testTimeout,
	);

	it.live(
		"renders the mobile settings index with disclosure rows and pushes on selection",
		() =>
			Effect.gen(function* () {
				const view = mountView("/settings");
				yield* Effect.promise(() => screen.findByRole("heading", { level: 1, name: "Settings" }));
				const sections = screen.getByTestId("settings-index-sections");
				const preferences = within(sections).getByRole("link", { name: "Preferences" });
				expect(preferences.querySelector('[data-app-icon="chevron-right"]')).not.toBeNull();

				fireEvent.click(preferences);
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/settings/preferences")),
				);

				view.router.history.back();
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/settings")),
				);
			}),
		testTimeout,
	);

	it.live(
		"replaces to preferences on desktop when /settings crosses into the desktop breakpoint",
		() => {
			const restore = stubDesktopMatchMedia();
			return Effect.gen(function* () {
				const view = mountView("/settings");
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/settings/preferences")),
				);
			}).pipe(Effect.ensuring(Effect.sync(restore)));
		},
		testTimeout,
	);

	it.live(
		"frames a compact settings route with its own bar and no drawer",
		() =>
			Effect.gen(function* () {
				mountView("/settings/preferences");
				yield* Effect.promise(() => screen.findByTestId("settings-sidebar"));
				expect(screen.getByTestId("screen-frame-bar")).toBeTruthy();
				expect(screen.getByRole("button", { name: "Go back" })).toBeTruthy();
				expect(screen.queryByRole("button", { name: "Open navigation" })).toBeNull();
				expect(screen.queryByRole("dialog", { name: "Navigation" })).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"frames a desktop settings page with the title in content and no back control",
		() => {
			const restore = stubDesktopMatchMedia();
			return Effect.gen(function* () {
				mountView("/settings/account");
				const heading = yield* Effect.promise(() =>
					screen.findByRole("heading", { level: 1, name: "Account" }),
				);

				expect(screen.queryByTestId("screen-frame-bar")).toBeNull();
				expect(heading.closest('[data-testid="screen-frame-bar"]')).toBeNull();
				expect(screen.queryByRole("button", { name: "Go back" })).toBeNull();
			}).pipe(Effect.ensuring(Effect.sync(restore)));
		},
		testTimeout,
	);

	it.live(
		"returns to the previous entry when back is used after navigating into a detail route",
		() =>
			Effect.gen(function* () {
				const view = mountView(["/p/test/plugin-1", "/settings"]);
				yield* Effect.promise(() => screen.findByRole("heading", { level: 1, name: "Settings" }));
				const sections = screen.getByTestId("settings-index-sections");

				fireEvent.click(within(sections).getByRole("link", { name: "Preferences" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/settings/preferences")),
				);

				fireEvent.click(screen.getByRole("button", { name: "Go back" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/settings")),
				);
			}),
		testTimeout,
	);

	it.live(
		"replaces to /settings on direct entry to a detail route",
		() =>
			Effect.gen(function* () {
				const view = mountView("/settings/preferences");
				yield* Effect.promise(() => screen.findByRole("heading", { name: "Preferences" }));

				fireEvent.click(screen.getByRole("button", { name: "Go back" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/settings")),
				);
				expect(view.router.history.canGoBack()).toBe(false);
			}),
		testTimeout,
	);

	it.live(
		"replaces to Home on direct entry to /settings",
		() =>
			Effect.gen(function* () {
				const view = mountView("/settings");
				yield* Effect.promise(() => screen.findByRole("heading", { level: 1, name: "Settings" }));

				fireEvent.click(screen.getByRole("button", { name: "Go back" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/home")),
				);
				expect(view.router.history.canGoBack()).toBe(false);
			}),
		testTimeout,
	);

	it.live(
		"keeps demo account actions and information available",
		() =>
			Effect.gen(function* () {
				const demo = { ...authenticated, accessClass: "demo" as const };
				mountView(
					"/settings/account",
					undefined,
					makeAuthStub({}, demo),
					undefined,
					undefined,
					undefined,
					makeOAuthRouteStubs({}, {}, { isNative: true }),
				);

				const avatar = yield* Effect.promise(() =>
					screen.findByRole("button", { name: "New avatar" }),
				);
				expect(avatar.hasAttribute("disabled")).toBe(false);
				expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
				expect(screen.getByRole("button", { name: "Sign out" }).hasAttribute("disabled")).toBe(
					false,
				);
			}),
		testTimeout,
	);

	it.live(
		"retries a failed account identity query",
		() =>
			Effect.gen(function* () {
				let sessionReads = 0;
				let retry = false;
				mountView(
					"/settings/account",
					undefined,
					makeAuthStub({
						settledSession: () => {
							sessionReads++;
							return sessionReads > 1 && !retry
								? Effect.die("account unavailable")
								: Effect.succeed(authenticated);
						},
					}),
				);

				yield* Effect.promise(() => screen.findByText("Couldn't load your account."));
				retry = true;
				fireEvent.click(screen.getByRole("button", { name: "Try again" }));

				yield* Effect.promise(() => screen.findByRole("button", { name: "New avatar" }));
				expect(sessionReads).toBeGreaterThan(2);
			}),
		testTimeout,
	);

	it.live(
		"renders the current identity: name, email, and user ID",
		() =>
			Effect.gen(function* () {
				mountView("/settings/account");
				yield* Effect.promise(() => screen.findByRole("button", { name: "New avatar" }));

				const profile = screen.getByRole("heading", { name: "Profile" }).closest("section");
				expect(profile).not.toBeNull();
				expect(profile?.textContent).toContain("Test User");
				expect(profile?.textContent).toContain("user@ryot.example");
				expect(profile?.textContent).not.toContain("user-1");
				expect(profile?.textContent).not.toContain("https://ryot.example");
			}),
		testTimeout,
	);

	it.live(
		"keeps server-wide sections off the account page",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/account",
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					makeOAuthRouteStubs({}, {}, { isNative: true }),
				);
				yield* Effect.promise(() => screen.findByRole("button", { name: "New avatar" }));

				expect(screen.queryByRole("heading", { name: "Server administration" })).toBeNull();
				expect(screen.queryByRole("heading", { name: "Server" })).toBeNull();
				expect(screen.queryByRole("heading", { name: "Version" })).toBeNull();
			}),
		testTimeout,
	);
	it.live(
		"hides two-factor management from accounts without a password",
		() =>
			Effect.gen(function* () {
				mountView("/settings/account");
				yield* Effect.promise(() => screen.findByRole("button", { name: "New avatar" }));

				expect(screen.queryByRole("heading", { name: "Two-factor authentication" })).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"hides two-factor management from the shared demo",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/account",
					undefined,
					makeAuthStub({}, { ...authenticated, accessClass: "demo" }),
					undefined,
					undefined,
					undefined,
					undefined,
					makeUserSettingsQueries(undefined, () => ({ enabled: true, available: true })),
				);
				yield* Effect.promise(() => screen.findByRole("button", { name: "New avatar" }));

				expect(screen.queryByRole("heading", { name: "Two-factor authentication" })).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"links web users to the hosted two-factor page with the current status",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/account",
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					makeUserSettingsQueries(undefined, () => ({ enabled: true, available: true })),
				);

				const heading = yield* Effect.promise(() =>
					screen.findByRole("heading", { name: "Two-factor authentication" }),
				);
				const section = heading.closest("section");
				if (section === null) {
					throw new Error("Two-factor heading must be inside a section");
				}
				yield* Effect.promise(() => within(section).findByText("On"));
				expect(within(section).getByRole("link", { name: "Manage" }).getAttribute("href")).toBe(
					"/oauth/two-factor?from=settings",
				);
			}),
		testTimeout,
	);

	it.live(
		"opens the hosted two-factor page natively and refreshes the status when it closes",
		() =>
			Effect.gen(function* () {
				const opened: string[] = [];
				mountView(
					"/settings/account",
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					makeOAuthRouteStubs(
						{},
						{
							openHostedManagement: (origin, path) =>
								Effect.sync(() => {
									opened.push(`${origin}${path}`);
								}),
						},
						{ isNative: true },
					),
					makeUserSettingsQueries(undefined, () => ({
						available: true,
						enabled: opened.length > 0,
					})),
				);

				const section = yield* settingsSection("Two-factor authentication");
				yield* Effect.promise(() => within(section).findByText("Off"));
				fireEvent.click(within(section).getByRole("button", { name: "Manage" }));

				yield* Effect.promise(() => within(section).findByText("On"));
				expect(opened).toEqual([`${server}/oauth/two-factor`]);
			}),
		testTimeout,
	);

	it.live(
		"opens the hosted passkeys page natively and refreshes the count when it closes",
		() =>
			Effect.gen(function* () {
				const opened: string[] = [];
				mountView(
					"/settings/account",
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					makeOAuthRouteStubs(
						{},
						{
							openHostedManagement: (origin, path) =>
								Effect.sync(() => {
									opened.push(`${origin}${path}`);
								}),
						},
						{ isNative: true },
					),
					makeUserSettingsQueries(undefined, undefined, () => opened.length),
				);

				const section = yield* settingsSection("Passkeys");
				yield* Effect.promise(() => within(section).findByText("None added"));
				fireEvent.click(within(section).getByRole("button", { name: "Manage" }));

				yield* Effect.promise(() => within(section).findByText("1 passkey"));
				expect(opened).toEqual([`${server}/oauth/passkeys`]);
			}),
		testTimeout,
	);

	it.live(
		"hides passkeys when the server disables password sign-in",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/account",
					undefined,
					undefined,
					makePublicApiStub([], true),
					undefined,
					undefined,
					makeOAuthRouteStubs({}, {}, { isNative: true }),
				);
				yield* Effect.promise(() => screen.findByRole("button", { name: "New avatar" }));

				yield* Effect.promise(() =>
					waitFor(() => expect(screen.queryByRole("heading", { name: "Passkeys" })).toBeNull()),
				);
			}),
		testTimeout,
	);

	it.live("saves a trimmed name and refreshes the account identity", () =>
		Effect.gen(function* () {
			let name: string = authenticated.user.name;
			const writes: string[] = [];
			const refreshes: boolean[] = [];
			mountView(
				"/settings/account",
				undefined,
				makeAuthStub({
					settledSession: (_origin, force = false) =>
						Effect.sync(() => {
							refreshes.push(force);
							return { ...authenticated, user: { ...authenticated.user, name } };
						}),
				}),
				undefined,
				undefined,
				makeUserSettingsStub({
					rename: (_scope, request) =>
						Effect.sync(() => {
							name = request.payload.name;
							writes.push(name);
						}),
				}),
			);
			const input = yield* Effect.promise(() => screen.findByRole("textbox", { name: "Name" }));
			expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
			fireEvent.change(input, { target: { value: "   " } });
			expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
			fireEvent.change(input, { target: { value: "  New Name  " } });
			fireEvent.click(screen.getByRole("button", { name: "Save" }));
			yield* Effect.promise(() => screen.findByText("Name saved"));
			yield* Effect.promise(() => screen.findByText("New Name"));
			expect(writes).toEqual(["New Name"]);
			expect(refreshes).toContain(true);
			expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
		}),
	);

	it.live("preserves the name draft after failure and prevents duplicate saves while pending", () =>
		Effect.gen(function* () {
			const gate = Deferred.makeUnsafe<void>();
			let attempts = 0;
			mountView(
				"/settings/account",
				undefined,
				undefined,
				undefined,
				undefined,
				makeUserSettingsStub({
					rename: () =>
						Effect.gen(function* () {
							attempts += 1;
							if (attempts === 1) {
								yield* Deferred.await(gate);
								return yield* new AuthenticatedApiError({ cause: "unavailable" });
							}
							return undefined;
						}),
				}),
			);
			const input = yield* Effect.promise(() => screen.findByRole("textbox", { name: "Name" }));
			fireEvent.change(input, { target: { value: "New Name" } });
			fireEvent.click(screen.getByRole("button", { name: "Save" }));
			yield* Effect.promise(() => screen.findByRole("button", { name: "Saving…" }));
			expect(input.hasAttribute("disabled")).toBe(true);
			expect(screen.getByRole("button", { name: "Saving…" }).hasAttribute("disabled")).toBe(true);
			yield* Deferred.succeed(gate, undefined);
			yield* Effect.promise(() => screen.findByText("Couldn't save your name. Try again."));
			expect(screen.getByDisplayValue("New Name")).toBe(input);
			fireEvent.click(screen.getByRole("button", { name: "Save" }));
			yield* Effect.promise(() => screen.findByText("Name saved"));
			expect(attempts).toBe(2);
		}),
	);

	it.live(
		"generates a new avatar and forces the session to refresh",
		() =>
			Effect.gen(function* () {
				const refreshes: boolean[] = [];
				let avatar: null | string = null;
				mountView(
					"/settings/account",
					undefined,
					makeAuthStub({
						settledSession: (_origin, forceRefresh = false) =>
							Effect.sync(() => {
								refreshes.push(forceRefresh);
								return { ...authenticated, user: { ...authenticated.user, image: avatar } };
							}),
					}),
					undefined,
					undefined,
					makeUserSettingsStub({
						refreshAvatar: () =>
							Effect.sync(() => {
								avatar = "https://ryot.example/avatar.png";
							}),
					}),
				);
				yield* Effect.promise(() => screen.findByRole("button", { name: "New avatar" }));
				const readsBeforeGenerate = refreshes.filter((forceRefresh) => !forceRefresh).length;

				fireEvent.click(screen.getByRole("button", { name: "New avatar" }));

				yield* Effect.promise(() =>
					waitFor(() => {
						expect(refreshes).toContain(true);
						expect(refreshes.filter((forceRefresh) => !forceRefresh).length).toBeGreaterThan(
							readsBeforeGenerate,
						);
					}),
				);
				expect(screen.getByRole("img", { name: "Test User's avatar" }).getAttribute("src")).toBe(
					"https://ryot.example/avatar.png",
				);
			}),
		testTimeout,
	);

	it.live(
		"disables the avatar action while it is pending",
		() =>
			Effect.gen(function* () {
				const gate = Deferred.makeUnsafe<void>();
				mountView(
					"/settings/account",
					undefined,
					undefined,
					undefined,
					undefined,
					makeUserSettingsStub({ refreshAvatar: () => Deferred.await(gate) }),
				);
				yield* Effect.promise(() => screen.findByRole("button", { name: "New avatar" }));

				fireEvent.click(screen.getByRole("button", { name: "New avatar" }));

				const pending = yield* Effect.promise(() =>
					screen.findByRole("button", { name: "Generating…" }),
				);
				expect(pending.hasAttribute("disabled")).toBe(true);
				yield* Deferred.succeed(gate, undefined);
				yield* Effect.promise(() => screen.findByRole("button", { name: "New avatar" }));
			}),
		testTimeout,
	);

	it.live(
		"reports a failed avatar generation and leaves the action available",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/account",
					undefined,
					undefined,
					undefined,
					undefined,
					makeUserSettingsStub({ refreshAvatar: () => Effect.die("avatar generation failed") }),
				);
				yield* Effect.promise(() => screen.findByRole("button", { name: "New avatar" }));

				fireEvent.click(screen.getByRole("button", { name: "New avatar" }));

				yield* Effect.promise(() =>
					screen.findByText("Couldn't generate a new avatar. Try again."),
				);
				expect(screen.getByRole("button", { name: "New avatar" }).hasAttribute("disabled")).toBe(
					false,
				);
			}),
		testTimeout,
	);

	it.live(
		"keeps the account visible if refreshing the session after avatar generation fails",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/account",
					undefined,
					makeAuthStub({
						settledSession: (_origin, forceRefresh = false) =>
							forceRefresh ? Effect.die("session refresh failed") : Effect.succeed(authenticated),
					}),
					undefined,
					undefined,
					makeUserSettingsStub({ refreshAvatar: () => Effect.void }),
				);
				yield* Effect.promise(() => screen.findByRole("button", { name: "New avatar" }));

				fireEvent.click(screen.getByRole("button", { name: "New avatar" }));

				yield* Effect.promise(() =>
					screen.findByText("Couldn't generate a new avatar. Try again."),
				);
				const profile = screen.getByRole("heading", { name: "Profile" }).closest("section");
				expect(profile?.textContent).toContain("user@ryot.example");
				expect(screen.getByRole("button", { name: "New avatar" }).hasAttribute("disabled")).toBe(
					false,
				);
			}),
		testTimeout,
	);

	it.live(
		"keeps account deletion separate from sign-out and allows cancellation before confirmation",
		() =>
			Effect.gen(function* () {
				const calls: boolean[] = [];
				mountView(
					"/settings/account",
					undefined,
					undefined,
					undefined,
					undefined,
					makeUserSettingsStub({
						selfDeletion: (_, confirm) => {
							calls.push(confirm);
							return Effect.succeed({ state: "ready" });
						},
					}),
				);
				const trigger = yield* Effect.promise(() =>
					screen.findByRole("button", { name: "Delete account" }),
				);
				fireEvent.click(trigger);
				const dialog = yield* Effect.promise(() =>
					screen.findByRole("dialog", { name: "Delete account" }),
				);
				expect(
					within(dialog).getByRole("link", { name: "Export a backup first" }).getAttribute("href"),
				).toContain("/settings/backups");
				expect(
					within(dialog).getByRole("button", { name: "Permanently delete my account" }),
				).toBeDefined();
				fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(screen.queryByRole("dialog", { name: "Delete account" })).toBeNull(),
					),
				);
				expect(calls).toEqual([false]);
			}),
		testTimeout,
	);

	it.live(
		"disables sign out while it is pending and navigates to /auth on success",
		() =>
			Effect.gen(function* () {
				const gate = Deferred.makeUnsafe<boolean>();
				const view = mountView(
					"/settings/account",
					undefined,
					makeAuthStub({ signOut: () => Deferred.await(gate) }),
				);
				yield* Effect.promise(() => screen.findByRole("heading", { name: "Account" }));

				fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
				const pending = yield* Effect.promise(() =>
					screen.findByRole("button", { name: "Signing out…" }),
				);
				expect(pending.hasAttribute("disabled")).toBe(true);

				yield* Deferred.succeed(gate, false);
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/auth")),
				);
			}),
		testTimeout,
	);

	it.live(
		"completes sign-out after the login closes during token removal",
		() =>
			Effect.gen(function* () {
				const authorization = makeAuthorizationState();
				const removeTokens = yield* Deferred.make<void>();
				const endSession = yield* Deferred.make<void>();
				let session: SettledAuthSession = authenticated;
				const view = mountView(
					"/settings/account",
					undefined,
					makeAuthStub({
						settledSession: () => Effect.sync(() => session),
						signOut: (origin) =>
							Effect.gen(function* () {
								session = unauthenticated;
								authorization.forServer(origin).replace(null);
								yield* Deferred.await(removeTokens);
								yield* Deferred.succeed(endSession, undefined);
								return true;
							}),
					}),
					undefined,
					undefined,
					undefined,
					makeOAuthRouteStubs({ authorization }),
				);
				yield* Effect.gen(function* () {
					const button = yield* Effect.promise(() =>
						screen.findByRole("button", { name: "Sign out" }),
					);
					fireEvent.click(button);
					yield* Effect.promise(() =>
						waitFor(() => {
							expect(view.interestEvents).toEqual(["acquire", "release"]);
							expect(button.isConnected).toBe(false);
						}),
					);
					yield* Deferred.succeed(removeTokens, undefined);
					yield* Deferred.await(endSession);
				}).pipe(Effect.ensuring(view.runtime.disposeEffect));
			}),
		testTimeout,
	);

	it.live(
		"stays put and renders a stable failure message when sign out fails",
		() =>
			Effect.gen(function* () {
				const view = mountView(
					"/settings/account",
					undefined,
					makeAuthStub({ signOut: () => Effect.die("sign out failed") }),
				);
				yield* Effect.promise(() => screen.findByRole("heading", { name: "Account" }));

				fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

				yield* Effect.promise(() => screen.findByText("Couldn't sign out."));
				expect(view.router.state.location.pathname).toBe("/settings/account");
				expect(screen.getByRole("button", { name: "Sign out" }).hasAttribute("disabled")).toBe(
					false,
				);
			}),
		testTimeout,
	);

	it.live(
		"leaves navigation to an external logout without refreshing account data",
		() =>
			Effect.gen(function* () {
				const signOuts: string[] = [];
				let sessionReads = 0;
				const view = mountView(
					"/settings/account",
					undefined,
					makeAuthStub({
						signOut: (origin) =>
							Effect.sync(() => {
								signOuts.push(origin);
								return true;
							}),
						settledSession: () =>
							Effect.sync(() => {
								sessionReads++;
								return authenticated;
							}),
					}),
				);
				yield* Effect.promise(() => screen.findByRole("button", { name: "Sign out" }));
				const readsBeforeSignOut = sessionReads;

				fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

				yield* Effect.promise(() => waitFor(() => expect(signOuts).toEqual([server])));
				yield* Effect.promise(() => screen.findByRole("button", { name: "Sign out" }));
				expect(view.router.state.location.pathname).toBe("/settings/account");
				expect(sessionReads).toBe(readsBeforeSignOut);
			}),
		testTimeout,
	);
});

describe("administration settings", () => {
	it.live(
		"opens standalone Instance Admin from the server administration card",
		() =>
			Effect.gen(function* () {
				const view = mountView("/settings/administration");
				const administration = yield* Effect.promise(() =>
					screen.findByRole("heading", { name: "Server administration" }),
				);
				const section = administration.closest("section");
				if (section === null) {
					throw new Error("Server administration heading must be inside a section");
				}
				expect(section.textContent).toContain("Requires an admin access token");

				fireEvent.click(within(section).getByRole("link", { name: /Instance Admin/ }));
				yield* Effect.promise(() => screen.findByRole("heading", { name: "Instance Admin" }));
				expect(view.router.state.location.pathname).toBe("/instance-admin/users");
				expect(screen.queryByTestId("authenticated-shell")).toBeNull();
				expect(screen.queryByRole("dialog", { name: "Navigation" })).toBeNull();
				expect(screen.queryByTitle("fixture plugin")).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"names the connected server on native and points at sign out to change it",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/administration",
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					makeOAuthRouteStubs({}, {}, { isNative: true }),
				);
				yield* Effect.promise(() => screen.findByRole("heading", { name: "Administration" }));

				const section = screen.getByRole("heading", { name: "Server" }).closest("section");
				expect(section?.textContent).toContain("https://ryot.example");
				expect(section?.textContent).toContain(
					"To connect this device to a different server, sign out from Account.",
				);
			}),
		testTimeout,
	);

	it.live(
		"hides the server section on web, where the origin cannot be changed",
		() =>
			Effect.gen(function* () {
				mountView("/settings/administration");
				yield* Effect.promise(() => screen.findByRole("heading", { name: "Administration" }));

				expect(screen.queryByRole("heading", { name: "Server" })).toBeNull();
			}),
		testTimeout,
	);
});

const mountPreferences = (
	userSettingsLayer = makeUserSettingsStub(),
	authLayer: Layer.Layer<AuthService> = AuthStub,
	settingsQueries: Layer.Layer<RyotQLApi> = makeUserSettingsQueries(),
) =>
	mountView(
		"/settings/preferences",
		undefined,
		authLayer,
		undefined,
		undefined,
		userSettingsLayer,
		undefined,
		settingsQueries,
	);

describe("preferences settings", () => {
	it.live(
		"keeps local appearance usable and makes demo server preferences read-only",
		() =>
			Effect.gen(function* () {
				let saves = 0;
				mountPreferences(
					makeUserSettingsStub({
						updatePreferences: () =>
							Effect.sync(() => {
								saves++;
							}),
					}),
					makeAuthStub({}, { ...authenticated, accessClass: "demo" }),
				);

				yield* Effect.promise(() => screen.findByText("This action isn't available in the demo."));
				expect(
					screen
						.getByRole("combobox", { name: "Content language: Default" })
						.hasAttribute("disabled"),
				).toBe(true);
				expect(screen.getByRole("button", { name: "Save changes" }).hasAttribute("disabled")).toBe(
					true,
				);
				const appearance = within(
					screen.getByRole("radiogroup", { name: "Appearance" }),
				).getAllByRole("radio")[0];
				expect(appearance.hasAttribute("disabled")).toBe(false);
				expect(saves).toBe(0);
			}),
		testTimeout,
	);

	it.live(
		"renders appearance beside the server-backed preferences",
		() =>
			Effect.gen(function* () {
				mountPreferences();
				yield* Effect.promise(() =>
					screen.findByRole("combobox", { name: "Content language: Default" }),
				);

				expect(screen.getByRole("radiogroup", { name: "Appearance" })).not.toBeNull();
				expect(screen.getByRole("heading", { name: "Language" })).not.toBeNull();
				expect(screen.getByRole("heading", { name: "Formats and reporting" })).not.toBeNull();
				expect(
					screen.getByText("Choose the language of the app and the content you discover."),
				).not.toBeNull();
				expect(screen.queryByRole("switch")).toBeNull();
				expect(screen.getByRole("combobox", { name: "Content language: Default" })).not.toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"submits only the changed preferences and reports the save",
		() =>
			Effect.gen(function* () {
				const saved: UserPreferencesPatch[] = [];
				let settingsReads = 0;
				let current = userSettings;
				const view = mountPreferences(
					makeUserSettingsStub({
						updatePreferences: (_scope, request) =>
							Effect.sync(() => {
								saved.push(request.payload);
								current = {
									...current,
									preferences: { ...current.preferences, ...request.payload },
								};
							}),
					}),
					undefined,
					makeUserSettingsQueries(() => {
						settingsReads++;
						return current;
					}),
				);
				const submit = yield* Effect.promise(() =>
					screen.findByRole("button", { name: "Save changes" }),
				);
				expect(submit.hasAttribute("disabled")).toBe(true);

				fireEvent.click(screen.getByRole("combobox", { name: "Content language: Default" }));
				chooseOption("Spanish");
				expect(submit.hasAttribute("disabled")).toBe(false);
				fireEvent.click(submit);

				yield* Effect.promise(() => screen.findByText("Preferences saved."));
				yield* Effect.promise(() => waitFor(() => expect(settingsReads).toBe(2)));
				expect(saved).toEqual([{ contentLanguage: "es" }]);
				expect(view.interestEvents).toEqual(["acquire", "reconnect"]);
				expect(screen.getByRole("button", { name: "Save changes" }).hasAttribute("disabled")).toBe(
					true,
				);
			}),
		testTimeout,
	);

	it.live(
		"validates and saves the account reporting timezone without changing language",
		() =>
			Effect.gen(function* () {
				const saved: UserPreferencesPatch[] = [];
				mountPreferences(
					makeUserSettingsStub({
						updatePreferences: (_scope, request) =>
							Effect.sync(() => {
								saved.push(request.payload);
							}),
					}),
				);
				const input = yield* Effect.promise(() =>
					screen.findByRole("textbox", { name: "Reporting time zone" }),
				);
				fireEvent.change(input, { target: { value: "+05:30" } });
				fireEvent.blur(input);
				yield* Effect.promise(() =>
					screen.findByText("Enter a time zone such as America/New_York."),
				);
				expect(screen.getByRole("button", { name: "Save changes" }).hasAttribute("disabled")).toBe(
					true,
				);
				fireEvent.change(input, { target: { value: "Asia/Kolkata" } });
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(
							screen.getByRole("button", { name: "Save changes" }).hasAttribute("disabled"),
						).toBe(false),
					),
				);
				fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
				yield* Effect.promise(() => screen.findByText("Preferences saved."));
				expect(saved).toEqual<unknown>([{ reportingTimeZone: "Asia/Kolkata" }]);
			}),
		testTimeout,
	);

	it.live(
		"submits interface language and week start choices without offering the pseudo-locale",
		() =>
			Effect.gen(function* () {
				const saved: UserPreferencesPatch[] = [];
				const view = mountPreferences(
					makeUserSettingsStub({
						updatePreferences: (_scope, request) =>
							Effect.sync(() => {
								saved.push(request.payload);
							}),
					}),
				);
				yield* Effect.promise(() => screen.findByRole("button", { name: "Save changes" }));

				fireEvent.click(screen.getByRole("combobox", { name: "Interface language: English" }));
				expect(screen.queryByRole("option", { name: /en-XA/ })).toBeNull();
				chooseOption("Use device language");
				fireEvent.click(
					screen.getByRole("combobox", {
						name: "First day of the week: Language default (Sunday)",
					}),
				);
				chooseOption("Monday");
				fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

				yield* Effect.promise(() => screen.findByText("Preferences saved."));
				expect(saved).toEqual([{ weekStart: 1, interfaceLocale: "en-US" }]);
				expect(view.interestEvents).toEqual(["acquire"]);
			}),
		testTimeout,
	);

	it.live(
		"submits a custom entity language code",
		() =>
			Effect.gen(function* () {
				const saved: UserPreferencesPatch[] = [];
				const view = mountPreferences(
					makeUserSettingsStub({
						updatePreferences: (_scope, request) =>
							Effect.sync(() => {
								saved.push(request.payload);
							}),
					}),
				);
				yield* Effect.promise(() => screen.findByRole("button", { name: "Save changes" }));

				fireEvent.click(screen.getByRole("combobox", { name: "Content language: Default" }));
				chooseOption("Other language…");
				fireEvent.change(screen.getByRole("textbox", { name: "Language code" }), {
					target: { value: "sv" },
				});
				fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

				yield* Effect.promise(() => screen.findByText("Preferences saved."));
				expect(saved).toEqual([{ contentLanguage: "sv" }]);
				expect(view.interestEvents).toEqual(["acquire", "reconnect"]);
			}),
		testTimeout,
	);

	it.live(
		"disables preference controls while a save is pending",
		() =>
			Effect.gen(function* () {
				const gate = Deferred.makeUnsafe<void>();
				mountPreferences(makeUserSettingsStub({ updatePreferences: () => Deferred.await(gate) }));
				yield* Effect.promise(() => screen.findByRole("button", { name: "Save changes" }));
				fireEvent.click(screen.getByRole("combobox", { name: "Content language: Default" }));
				chooseOption("Spanish");
				fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

				const savingButton = yield* Effect.promise(() =>
					screen.findByRole("button", { name: "Saving…" }),
				);
				expect(savingButton.hasAttribute("disabled")).toBe(true);
				expect(
					screen
						.getByRole("combobox", { name: "Content language: Spanish" })
						.hasAttribute("disabled"),
				).toBe(true);

				yield* Deferred.succeed(gate, undefined);
				yield* Effect.promise(() => screen.findByText("Preferences saved."));
			}),
		testTimeout,
	);

	it.live(
		"does not reconnect when an entity language save fails",
		() =>
			Effect.gen(function* () {
				const view = mountPreferences(
					makeUserSettingsStub({ updatePreferences: () => Effect.die("save failed") }),
				);
				yield* Effect.promise(() => screen.findByRole("button", { name: "Save changes" }));
				fireEvent.click(screen.getByRole("combobox", { name: "Content language: Default" }));
				chooseOption("Spanish");
				fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
				yield* Effect.promise(() => screen.findByText("Couldn't save preferences. Try again."));
				expect(view.interestEvents).toEqual(["acquire"]);
			}),
		testTimeout,
	);

	it.live(
		"keeps the edit available and explains a failed save",
		() =>
			Effect.gen(function* () {
				mountPreferences(
					makeUserSettingsStub({ updatePreferences: () => Effect.die("preference update failed") }),
				);
				yield* Effect.promise(() => screen.findByRole("button", { name: "Save changes" }));

				fireEvent.click(screen.getByRole("combobox", { name: "Content language: Default" }));
				chooseOption("Spanish");
				fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

				yield* Effect.promise(() => screen.findByText("Couldn't save preferences. Try again."));
				expect(
					screen
						.getByRole("combobox", { name: "Content language: Spanish" })
						.hasAttribute("disabled"),
				).toBe(false);
				expect(screen.getByRole("button", { name: "Save changes" }).hasAttribute("disabled")).toBe(
					false,
				);
			}),
		testTimeout,
	);

	it.live(
		"keeps preferences visible when their mutation refresh fails",
		() =>
			Effect.gen(function* () {
				let settingsReads = 0;
				mountPreferences(
					makeUserSettingsStub({ updatePreferences: () => Effect.void }),
					undefined,
					makeUserSettingsQueries(() => {
						settingsReads++;
						if (settingsReads > 1) {
							throw new Error("settings refresh failed");
						}
						return userSettings;
					}),
				);
				yield* Effect.promise(() =>
					screen.findByRole("combobox", { name: "Content language: Default" }),
				);

				fireEvent.click(screen.getByRole("combobox", { name: "Content language: Default" }));
				chooseOption("Spanish");
				const language = screen.getByRole("combobox", { name: "Content language: Spanish" });
				fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

				yield* Effect.promise(() => screen.findByText("Preferences saved."));
				yield* Effect.promise(() => waitFor(() => expect(settingsReads).toBe(2)));
				expect(screen.getByRole("combobox", { name: "Content language: Spanish" })).toBe(language);
				expect(screen.queryByText("Couldn't load your settings. Try again.")).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"keeps appearance usable when the settings request fails",
		() =>
			Effect.gen(function* () {
				mountPreferences(
					makeUserSettingsStub(),
					AuthStub,
					makeUserSettingsQueries(() => {
						throw new Error("settings unavailable");
					}),
				);
				yield* Effect.promise(() => screen.findByRole("heading", { name: "Preferences" }));

				expect(screen.getByRole("radiogroup", { name: "Appearance" })).not.toBeNull();
				yield* Effect.promise(() => screen.findByText("Couldn't load your settings. Try again."));
			}),
		testTimeout,
	);
});

describe("pro instance badge", () => {
	it.live(
		"crowns the sidebar account avatar when the server key is validated",
		() =>
			Effect.gen(function* () {
				mountView("/settings/preferences", undefined, undefined, makePublicApiStub(["pro"]));
				const sidebar = yield* Effect.promise(() => screen.findByTestId("desktop-sidebar"));

				expect(within(sidebar).getByRole("img", { name: "Ryot Pro" })).not.toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"leaves the sidebar account avatar plain when the server key is not validated",
		() =>
			Effect.gen(function* () {
				mountView("/settings/preferences");
				const sidebar = yield* Effect.promise(() => screen.findByTestId("desktop-sidebar"));

				expect(within(sidebar).queryByRole("img", { name: "Ryot Pro" })).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"falls back to the community badge when the system config cannot be read",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/preferences",
					undefined,
					undefined,
					Layer.succeed(PublicApi, {
						checkHealth: () => Effect.void,
						getServerCompatibility: () => Effect.die("not used"),
						getSystemConfig: () => Effect.fail(new PublicApiError({ cause: "offline" })),
					}),
				);
				const sidebar = yield* Effect.promise(() => screen.findByTestId("desktop-sidebar"));

				expect(within(sidebar).queryByRole("img", { name: "Ryot Pro" })).toBeNull();
				expect(screen.getByRole("heading", { name: "Preferences" })).not.toBeNull();
			}),
		testTimeout,
	);
});

const pluginSettingsQueries = makeRyotQLApi({
	execute: () =>
		Effect.succeed({
			data: {
				installations: {
					items: [],
					type: "rows",
					pageInfo: { limit: 100, hasMore: false, nextCursor: null },
				},
			},
		}),
});

describe("plugin preferences", () => {
	it.live(
		"lists a plugin without preferences and changes its permissions",
		() =>
			Effect.gen(function* () {
				const scope = { serverUrl: server, userId: authenticated.user.id };
				yield* Effect.addFinalizer(() => Effect.sync(() => localStorage.clear()));
				const permissions = createPluginPermissions(localStorage);
				const awake = devicePermissionKey("installation-1", "keep-awake");
				permissions.allowData(scope, ["installation-1", "installation-2"]);
				permissions.decide(scope, awake, false);
				mountView(
					"/settings/plugin-preferences",
					[{ ...catalog[0], capabilities: ["keep-awake", "scheduled-alerts"] }],
					undefined,
					undefined,
					{ ...makeStorageStub(), permissions },
					undefined,
					undefined,
					pluginSettingsQueries,
				);

				const main = within(yield* Effect.promise(() => screen.findByRole("main")));
				fireEvent.click(yield* Effect.promise(() => main.findByRole("link", { name: "Fixture" })));
				const access = yield* Effect.promise(() =>
					screen.findByRole("switch", { name: "Data access" }),
				);
				expect(access.getAttribute("aria-checked")).toBe("true");
				expect(screen.queryByRole("switch", { name: "Schedule alerts" })).toBeNull();

				fireEvent.click(access);
				expect(access.getAttribute("aria-checked")).toBe("false");
				expect(permissions.allowsData(scope, ["installation-1"])).toBe(false);
				expect(permissions.allowsData(scope, ["installation-2"])).toBe(true);
				fireEvent.click(access);
				expect(permissions.allowsData(scope, ["installation-1"])).toBe(true);

				fireEvent.click(screen.getByRole("switch", { name: "Keep the screen awake" }));
				expect(permissions.decision(scope, awake)).toBe(true);
			}),
		testTimeout,
	);
});

const mainContents = () => document.querySelectorAll("#main-content");

describe("document title and skip-link target", () => {
	it.live(
		"titles a literal kernel route and gives the skip link a single target",
		() =>
			Effect.gen(function* () {
				mountView("/navigation");
				yield* Effect.promise(() => screen.findByRole("heading", { name: "Edit navigation" }));

				yield* Effect.promise(() =>
					waitFor(() => expect(document.title).toBe("Edit navigation — Ryot")),
				);
				expect(mainContents()).toHaveLength(1);
			}),
		testTimeout,
	);

	it.live(
		"titles an AuthStatus branch from the shared frame",
		() =>
			Effect.gen(function* () {
				mountView("/auth", undefined, makeAuthStub({}, unauthenticated));
				yield* Effect.promise(() => screen.findByRole("heading", { name: "Opening sign-in" }));

				yield* Effect.promise(() =>
					waitFor(() => expect(document.title).toBe("Opening sign-in — Ryot")),
				);
				expect(mainContents()).toHaveLength(1);
			}),
		testTimeout,
	);

	it.live(
		"retitles when navigating between routes",
		() =>
			Effect.gen(function* () {
				const view = mountView("/settings/preferences");
				yield* Effect.promise(() => screen.findByRole("heading", { name: "Preferences" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(document.title).toBe("Preferences — Ryot")),
				);

				yield* Effect.promise(() => view.router.navigate({ href: "/settings/account" }));
				yield* Effect.promise(() => waitFor(() => expect(document.title).toBe("Account — Ryot")));
				expect(mainContents()).toHaveLength(1);
			}),
		testTimeout,
	);
});
