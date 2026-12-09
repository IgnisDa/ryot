import { describe, expect } from "bun:test";

import { Capacitor } from "@capacitor/core";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime } from "effect";

import { AdminApi, AdminApiError, type AdminApiService } from "#/api/admin";
import { InstanceAdminApi } from "#/api/instance-admin";
import { KernelApiTestLayer } from "#/api/ports.test-layer";
import { InstanceAdminImpersonationService } from "#/modules/instance-admin/impersonation";
import { InstanceAdminService } from "#/modules/instance-admin/service";
import {
	InstanceAdminSessionService,
	makeInstanceAdminSessionService,
} from "#/modules/instance-admin/session";
import { createBackInterceptors } from "#/modules/navigation/back-interceptors";
import { pluginBridgeServicesTestLayer } from "#/modules/pages/bridge/services.test-layer";
import { makePluginCatalogEventsTestLayer } from "#/modules/plugins/catalog/events.test-layer";
import { makePluginCatalog } from "#/modules/plugins/catalog/service.test-layer";
import { ServerService } from "#/modules/server/service";
import { getRouter } from "#/router";
import {
	catalog,
	ClientPageSessionsRouteStubs,
	CustomizeRouteStubs,
	DeviceRouteStubs,
	i18n,
	ImportsRouteStubs,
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
	server,
	theme,
} from "#/routes/-route-fixtures";

const makeView = (
	path = "/instance-admin",
	selected: null | typeof server = server,
	adminService: AdminApiService = {
		run: () => Effect.die("not used"),
		download: () => Effect.die("not used"),
	},
) => {
	const events = makePluginCatalogEventsTestLayer();
	const sessions = makeInstanceAdminSessionService(() => "god-session");
	const instanceAdmin = InstanceAdminApi.layer.pipe(
		Layer.provide(Layer.succeed(AdminApi, adminService)),
	);
	const session = Layer.succeed(InstanceAdminSessionService, sessions);
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(
			ProviderAddRouteStubs,
			ImportsRouteStubs,
			IntegrationRouteStubs,
			NotificationChannelRouteStubs,
			NotificationChannelRouteStubs,
			makeAuthStub({ settledSession: () => Effect.die("OAuth guard must not run") }),
			ManagedAssetRouteStubs,
			makePublicApiStub(),
			KernelApiTestLayer,
			PagesApiRouteStubs,
			ClientPageSessionsRouteStubs,
			events.layer,
			instanceAdmin,
			session,
			Layer.succeed(InstanceAdminImpersonationService, {
				start: () =>
					Effect.succeed({
						native: false,
						url: "https://ryot.example/oauth/impersonate#ticket=test",
					}),
			}),
			InstanceAdminService.layer.pipe(Layer.provide(instanceAdmin), Layer.provide(session)),
			Layer.succeed(ServerService, {
				connect: () => Effect.void,
				forgetCompatibility: Effect.void,
				selected: Effect.succeed(selected),
				compatibility: () => Effect.die("not used"),
			}),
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
	const view = render(<RouterProvider router={router} />);
	return { ...view, router, runtime, sessions };
};

describe("Instance Admin route", () => {
	it.live(
		"is outside the OAuth gate and redirects the index to users",
		() =>
			Effect.gen(function* () {
				const view = makeView();

				yield* Effect.promise(() => screen.findByRole("heading", { name: "Instance Admin" }));
				expect(view.router.state.location.pathname).toBe("/instance-admin/users");
				expect(screen.queryByTestId("authenticated-shell")).toBeNull();
				expect(screen.queryByRole("dialog", { name: "Navigation" })).toBeNull();
				expect(screen.queryByTitle("fixture plugin")).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"redirects a native client without a selected server to onboarding with a return path",
		() => {
			const native = Capacitor.isNativePlatform;
			Capacitor.isNativePlatform = () => true;
			return Effect.gen(function* () {
				const view = makeView("/instance-admin/migration-report", null);
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/onboarding")),
				);
				expect(view.router.state.location.search.redirect).toBe("/instance-admin/migration-report");
			}).pipe(Effect.ensuring(Effect.sync(() => (Capacitor.isNativePlatform = native))));
		},
		testTimeout,
	);

	it.live(
		"requires a trimmed token, clears errors on edit, and submits with Enter",
		() =>
			Effect.gen(function* () {
				const user = userEvent.setup();
				const view = makeView("/instance-admin/users");
				const token = yield* Effect.promise(() => screen.findByLabelText("Admin access token"));

				yield* Effect.promise(() => user.type(token, "   "));
				const form = token.closest("form");
				if (form === null) {
					throw new Error("Token input must be inside a form");
				}
				fireEvent.submit(form);
				const alert = yield* Effect.promise(() => screen.findByRole("alert"));
				expect(alert.textContent).toBe("Enter an admin access token.");

				yield* Effect.promise(() => user.type(token, " admin-token "));
				expect(screen.queryByRole("alert")).toBeNull();
				yield* Effect.promise(() => user.type(token, "{Enter}"));

				yield* Effect.promise(() => screen.findByRole("heading", { name: "Users" }));
				expect(
					yield* Effect.promise(() => view.runtime.runPromise(view.sessions.get("god-session"))),
				).toEqual({ origin: server, token: "admin-token" });
			}),
		testTimeout,
	);

	it.live(
		"locks, clears the memory session, and shows the token gate again",
		() =>
			Effect.gen(function* () {
				const user = userEvent.setup();
				const view = makeView("/instance-admin/users");
				const token = yield* Effect.promise(() => screen.findByLabelText("Admin access token"));
				yield* Effect.promise(() => user.type(token, "token{Enter}"));
				yield* Effect.promise(() => screen.findByRole("heading", { name: "Users" }));

				yield* Effect.promise(() => user.click(screen.getByRole("button", { name: "Lock" })));
				yield* Effect.promise(() => screen.findByLabelText("Admin access token"));
				expect(screen.queryByRole("alert")).toBeNull();
				yield* Effect.promise(() =>
					waitFor(() =>
						view.runtime.runPromise(
							view.sessions
								.get("god-session")
								.pipe(Effect.map((session) => expect(session).toBeNull())),
						),
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"relocks on an unauthorized request with an invalid-token message that editing clears",
		() =>
			Effect.gen(function* () {
				const user = userEvent.setup();
				const view = makeView("/instance-admin/users", server, {
					download: () => Effect.die("not used"),
					run: () =>
						Effect.fail(
							new AdminApiError({
								cause: new AuthUnauthorized({ reason: { code: "admin-access-required" } }),
							}),
						),
				});

				const token = yield* Effect.promise(() => screen.findByLabelText("Admin access token"));
				yield* Effect.promise(() => user.type(token, "token{Enter}"));
				const alert = yield* Effect.promise(() => screen.findByRole("alert"));
				expect(alert.textContent).toBe("The admin access token is invalid or expired.");
				yield* Effect.promise(() =>
					waitFor(() =>
						view.runtime.runPromise(
							view.sessions
								.get("god-session")
								.pipe(Effect.map((session) => expect(session).toBeNull())),
						),
					),
				);

				yield* Effect.promise(() =>
					user.type(screen.getByLabelText("Admin access token"), "replacement"),
				);
				expect(screen.queryByRole("alert")).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"navigates between sections from the standalone shell",
		() =>
			Effect.gen(function* () {
				const user = userEvent.setup();
				const view = makeView("/instance-admin/users");
				const token = yield* Effect.promise(() => screen.findByLabelText("Admin access token"));
				yield* Effect.promise(() => user.type(token, "token{Enter}"));
				const sidebar = yield* Effect.promise(() => screen.findByTestId("instance-admin-sidebar"));

				yield* Effect.promise(() =>
					user.click(within(sidebar).getByRole("link", { name: "Migration report" })),
				);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(view.router.state.location.pathname).toBe("/instance-admin/migration-report"),
					),
				);
				expect(screen.getByRole("heading", { name: "Migration report" })).toBeTruthy();
				expect(
					within(sidebar)
						.getByRole("link", { name: "Migration report" })
						.getAttribute("aria-current"),
				).toBe("page");
			}),
		testTimeout,
	);
});
