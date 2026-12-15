import { describe, expect } from "bun:test";

import type { ContractRequest } from "@ryot-io/contract/client";
import {
	type ApplicationArrangement,
	ApplicationConflict,
} from "@ryot-io/contract/modules/applications/schemas";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { objectContaining, stringContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { KernelApiTestLayer } from "#/api/ports.test-layer";
import type { AuthService } from "#/modules/auth/service";
import { createBackInterceptors } from "#/modules/navigation/back-interceptors";
import { pluginBridgeServicesTestLayer } from "#/modules/pages/bridge/services.test-layer";
import { makePluginCatalogEventsTestLayer } from "#/modules/plugins/catalog/events.test-layer";
import { makePluginCatalog } from "#/modules/plugins/catalog/service.test-layer";
import { ClientStorage } from "#/persistence/storage";
import { getRouter } from "#/router";
import {
	arrangement,
	authenticated,
	catalog,
	ClientPageSessionsRouteStubs,
	DeviceRouteStubs,
	i18n,
	ImportsRouteStubs,
	InstanceAdminRouteStubs,
	IntegrationRouteStubs,
	makeApplicationRouteStubs,
	makeAuthStub,
	makePublicApiStub,
	makeStorageStub,
	ManagedAssetRouteStubs,
	NotificationChannelRouteStubs,
	OAuthRouteStubs,
	PagesApiRouteStubs,
	pluginMessages,
	ProviderAddRouteStubs,
	ServerStub,
	stubCompactMatchMedia,
	stubDesktopMatchMedia,
	theme,
} from "#/routes/-route-fixtures";

type Arrangement = typeof ApplicationArrangement.Type;
type Edit =
	| ({ readonly kind: "revert" } & ContractRequest<"applications", "revertChange">["payload"])
	| ({ readonly kind: "select" } & ContractRequest<"applications", "replaceSelection">["payload"]);

const stale = new AuthenticatedApiError({
	cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
});

const makeApplication = (initial: Arrangement, options: { readonly staleOnce?: boolean } = {}) => {
	const edits: Edit[] = [];
	let current = initial;
	let staleOnce = options.staleOnce === true;
	const accept = (selection: Arrangement["selection"], changed: boolean) => {
		current = {
			...current,
			selection,
			revision: current.revision + 1,
			active: selection ?? arrangement.active,
		};
		const applicationId = "application-1";
		return {
			home: [],
			applicationId,
			revision: current.revision,
			latestChange: changed
				? {
						applicationId,
						revision: current.revision,
						description: kernelMessage("setup-change.navigation"),
					}
				: null,
		};
	};
	return {
		edits,
		change: (next: Partial<Arrangement>) => {
			current = { ...current, ...next };
		},
		layer: makeApplicationRouteStubs({
			arrangement: () => Effect.sync(() => current),
			revertChange: (_scope, request) =>
				Effect.sync(() => {
					edits.push({ kind: "revert", ...request.payload });
					return accept(initial.selection, false);
				}),
			replaceSelection: (_scope, request) =>
				Effect.suspend(() => {
					edits.push({ kind: "select", ...request.payload });
					if (staleOnce) {
						staleOnce = false;
						return Effect.fail(stale);
					}
					if (request.payload.expectedRevision !== current.revision) {
						return Effect.fail(stale);
					}
					return Effect.succeed(accept(request.payload.selection, true));
				}),
		}),
	};
};

const mountView = (
	initialEntries: readonly string[],
	application: ReturnType<typeof makeApplication>,
	auth: Layer.Layer<AuthService> = makeAuthStub(),
) => {
	const events = makePluginCatalogEventsTestLayer();
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(
			ProviderAddRouteStubs,
			ImportsRouteStubs,
			IntegrationRouteStubs,
			NotificationChannelRouteStubs,
			auth,
			InstanceAdminRouteStubs,
			ServerStub,
			ManagedAssetRouteStubs,
			makePublicApiStub(),
			KernelApiTestLayer,
			application.layer,
			pluginMessages(),
			PagesApiRouteStubs,
			ClientPageSessionsRouteStubs,
			events.layer,
			makePluginCatalog(catalog),
			DeviceRouteStubs,
			pluginBridgeServicesTestLayer,
		).pipe(
			Layer.provideMerge(OAuthRouteStubs),
			Layer.provideMerge(Layer.succeed(ClientStorage, makeStorageStub())),
		),
	);
	const router = getRouter(
		{ i18n, theme, runtime, backInterceptors: createBackInterceptors() },
		createMemoryHistory({ initialEntries: [...initialEntries] }),
	);
	const view = render(<RouterProvider router={router} />);
	return { ...view, router };
};

const desktop = <A, E, R>(test: () => Effect.Effect<A, E, R>) => {
	const restore = stubDesktopMatchMedia();
	return Effect.suspend(test).pipe(Effect.ensuring(Effect.sync(restore)));
};

const compact = <A, E, R>(test: () => Effect.Effect<A, E, R>) => {
	const restore = stubCompactMatchMedia();
	return Effect.suspend(test).pipe(Effect.ensuring(Effect.sync(restore)));
};

const sidebar = () =>
	Effect.map(
		Effect.promise(() => screen.findByTestId("desktop-sidebar")),
		within,
	);

const shownNames = () =>
	within(screen.getByRole("list", { name: "In navigation" }))
		.getAllByRole("listitem")
		.map((row) => row.textContent);

describe("application navigation", () => {
	it.live(
		"opens Home from the root URL",
		() =>
			desktop(() =>
				Effect.gen(function* () {
					const view = mountView(["/"], makeApplication(arrangement));
					yield* Effect.promise(() =>
						waitFor(() => expect(view.router.state.location.pathname).toBe("/home")),
					);
					const panel = yield* sidebar();
					yield* Effect.promise(() => panel.findByRole("link", { name: "Fixture View" }));
					expect(panel.getByRole("link", { name: "Home" }).getAttribute("aria-current")).toBe(
						"page",
					);
					expect(panel.getAllByRole("link").map((link) => link.textContent)).toEqual<unknown>([
						"Home",
						"History",
						"Fixture",
						"Fixture View",
						"Fixture Collection",
						stringContaining("Test User"),
					]);
					expect(panel.queryByRole("menu")).toBeNull();
				}),
			),
		testTimeout,
	);

	it.live(
		"keeps a direct link to a page outside the arrangement working",
		() =>
			desktop(() =>
				Effect.gen(function* () {
					const view = mountView(
						["/p/test/plugin-1"],
						makeApplication({ ...arrangement, active: [], selection: [] }),
					);
					yield* Effect.promise(() => screen.findByTitle("Fixture plugin"));
					const panel = yield* sidebar();
					yield* Effect.promise(() => panel.findByRole("button", { name: "Edit navigation" }));
					expect(panel.queryByRole("link", { name: "Fixture" })).toBeNull();
					expect(
						panel.getAllByRole("link").filter((link) => link.hasAttribute("aria-current")),
					).toEqual([]);
					expect(view.router.state.location.pathname).toBe("/p/test/plugin-1");
				}),
			),
		testTimeout,
	);

	it.live(
		"saves a removal, an addition and a new order in one checked edit",
		() =>
			desktop(() =>
				Effect.gen(function* () {
					const application = makeApplication(arrangement);
					const view = mountView(["/home", "/navigation"], application);
					const panel = yield* sidebar();
					yield* Effect.promise(() => panel.findByRole("list", { name: "In navigation" }));

					fireEvent.click(panel.getByRole("button", { name: "Remove Fixture" }));
					fireEvent.click(panel.getByRole("button", { name: "Add Global View" }));
					fireEvent.keyDown(panel.getByRole("button", { name: "Reorder Global View" }), {
						key: "Home",
					});
					expect(shownNames()).toEqual(["Global View", "Fixture View", "Fixture Collection"]);
					fireEvent.click(panel.getByRole("button", { name: "Save navigation" }));

					yield* Effect.promise(() =>
						waitFor(() => expect(view.router.state.location.pathname).toBe("/home")),
					);
					expect(application.edits).toEqual<unknown>([
						objectContaining({
							kind: "select",
							expectedRevision: 3,
							selection: ["view:global-view", "view:fixture-view", "collection:collection-1"],
						}),
					]);
					const shell = yield* sidebar();
					yield* Effect.promise(() =>
						waitFor(() => expect(shell.queryByRole("link", { name: "Fixture" })).toBeNull()),
					);
					expect(shell.getByRole("link", { name: "Global View" })).toBeTruthy();
				}),
			),
		testTimeout,
	);

	it.live(
		"keeps the draft when another device changed navigation first",
		() =>
			desktop(() =>
				Effect.gen(function* () {
					const application = makeApplication(arrangement);
					mountView(["/home", "/navigation"], application);
					const panel = yield* sidebar();
					yield* Effect.promise(() => panel.findByRole("list", { name: "In navigation" }));

					fireEvent.click(panel.getByRole("button", { name: "Remove Fixture Collection" }));
					application.change({ revision: 7 });
					fireEvent.click(panel.getByRole("button", { name: "Save navigation" }));

					yield* Effect.promise(() => panel.findByText("Navigation changed on another device."));
					expect(shownNames()).toEqual(["Fixture", "Fixture View"]);
					fireEvent.click(panel.getByRole("button", { name: "Keep my changes" }));
					fireEvent.click(panel.getByRole("button", { name: "Save navigation" }));

					yield* Effect.promise(() =>
						waitFor(() =>
							expect(
								application.edits.map((edit) =>
									"expectedRevision" in edit ? edit.expectedRevision : null,
								),
							).toEqual([3, 7]),
						),
					);
					expect(application.edits.at(-1)).toEqual<unknown>(
						objectContaining({ selection: ["overview:installation-1", "view:fixture-view"] }),
					);
				}),
			),
		testTimeout,
	);

	it.live(
		"retries an unconfirmed save with the same submission",
		() =>
			desktop(() =>
				Effect.gen(function* () {
					const failures = [new AuthenticatedApiError({ cause: new Error("offline") })];
					const edits: Array<ContractRequest<"applications", "replaceSelection">["payload"]> = [];
					const application = makeApplication(arrangement);
					const view = mountView(["/home", "/navigation"], {
						...application,
						layer: makeApplicationRouteStubs({
							arrangement: () => Effect.succeed(arrangement),
							replaceSelection: (_scope, request) =>
								Effect.suspend(() => {
									edits.push(request.payload);
									const failure = failures.shift();
									return failure === undefined
										? Effect.succeed({
												home: [],
												revision: 4,
												latestChange: null,
												applicationId: "application-1",
											})
										: Effect.fail(failure);
								}),
						}),
					});
					const panel = yield* sidebar();
					yield* Effect.promise(() => panel.findByRole("list", { name: "In navigation" }));

					fireEvent.click(panel.getByRole("button", { name: "Remove Fixture" }));
					fireEvent.click(panel.getByRole("button", { name: "Save navigation" }));
					yield* Effect.promise(() => panel.findByText("Couldn't save navigation. Try again."));
					fireEvent.click(panel.getByRole("button", { name: "Save navigation" }));

					yield* Effect.promise(() =>
						waitFor(() => expect(view.router.state.location.pathname).toBe("/home")),
					);
					expect(edits).toHaveLength(2);
					expect(edits[1]).toEqual(edits[0]);
				}),
			),
		testTimeout,
	);

	it.live(
		"resets to defaults and undoes the reset from the setup toast",
		() =>
			desktop(() =>
				Effect.gen(function* () {
					const application = makeApplication({
						...arrangement,
						active: ["view:global-view"],
						selection: ["view:global-view"],
					});
					mountView(["/home", "/navigation"], application);
					const panel = yield* sidebar();
					yield* Effect.promise(() => panel.findByRole("list", { name: "In navigation" }));

					fireEvent.click(panel.getByRole("button", { name: "Reset to defaults" }));
					const toast = yield* Effect.promise(() =>
						screen.findByRole("article", { name: "Your setup: Changed navigation" }),
					);
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(shownNames()).toEqual(["Fixture", "Fixture View", "Fixture Collection"]),
						),
					);
					fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));

					yield* Effect.promise(() => within(toast).findByText("Undone"));
					yield* Effect.promise(() => waitFor(() => expect(shownNames()).toEqual(["Global View"])));
					expect(application.edits).toEqual<unknown>([
						objectContaining({ kind: "select", selection: null, expectedRevision: 3 }),
						objectContaining({ revision: 4, kind: "revert", applicationId: "application-1" }),
					]);
				}),
			),
		testTimeout,
	);

	it.live(
		"marks a page that can't be resolved and lets it be removed",
		() =>
			desktop(() =>
				Effect.gen(function* () {
					const application = makeApplication({
						...arrangement,
						active: ["view:retired", "view:fixture-view"],
						selection: ["view:retired", "view:fixture-view"],
					});
					mountView(["/home", "/navigation"], application);
					const panel = yield* sidebar();
					yield* Effect.promise(() => panel.findByRole("list", { name: "In navigation" }));

					expect(shownNames()).toEqual(["Unavailable pageUnavailable", "Fixture View"]);
					fireEvent.click(panel.getByRole("button", { name: "Remove Unavailable page" }));
					fireEvent.click(panel.getByRole("button", { name: "Save navigation" }));
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(application.edits).toEqual<unknown>([
								objectContaining({ selection: ["view:fixture-view"] }),
							]),
						),
					);
				}),
			),
		testTimeout,
	);

	it.live(
		"asks before discarding unsaved changes",
		() =>
			desktop(() =>
				Effect.gen(function* () {
					const application = makeApplication(arrangement);
					const view = mountView(["/home", "/navigation"], application);
					const panel = yield* sidebar();
					yield* Effect.promise(() => panel.findByRole("list", { name: "In navigation" }));

					fireEvent.click(panel.getByRole("button", { name: "Remove Fixture" }));
					fireEvent.click(panel.getByRole("button", { name: "Close navigation editor" }));
					const dialog = yield* Effect.promise(() =>
						screen.findByRole("alertdialog", { name: "Discard navigation changes?" }),
					);
					fireEvent.click(within(dialog).getByRole("button", { name: "Discard" }));

					yield* Effect.promise(() =>
						waitFor(() => expect(view.router.state.location.pathname).toBe("/home")),
					);
					expect(application.edits).toEqual([]);
				}),
			),
		testTimeout,
	);

	it.live(
		"opens read-only for demo sessions",
		() =>
			desktop(() =>
				Effect.gen(function* () {
					const application = makeApplication(arrangement);
					mountView(
						["/navigation"],
						application,
						makeAuthStub({}, { ...authenticated, accessClass: "demo" }),
					);
					const panel = yield* sidebar();
					yield* Effect.promise(() => panel.findByRole("list", { name: "In navigation" }));

					expect(panel.getByText("This action isn't available in the demo.")).toBeTruthy();
					expect(
						panel.getByRole("button", { name: "Remove Fixture" }).hasAttribute("disabled"),
					).toBe(true);
					expect(
						panel.getByRole("button", { name: "Add Global View" }).hasAttribute("disabled"),
					).toBe(true);
					expect(
						panel.getByRole("button", { name: "Save navigation" }).hasAttribute("disabled"),
					).toBe(true);
				}),
			),
		testTimeout,
	);
});

describe("phone navigation", () => {
	it.live(
		"reaches Home, the first pages and search without the drawer",
		() =>
			compact(() =>
				Effect.gen(function* () {
					const view = mountView(
						["/p/test/plugin-1"],
						makeApplication({
							...arrangement,
							active: [...arrangement.active, "view:global-view"],
						}),
					);
					const bar = within(yield* Effect.promise(() => screen.findByTestId("phone-bar")));
					yield* Effect.promise(() => bar.findByRole("link", { name: "Fixture View" }));

					expect(bar.getAllByRole("link").map((link) => link.textContent)).toEqual([
						"Home",
						"Fixture",
						"Fixture View",
					]);
					expect(bar.getByRole("link", { name: "Fixture" }).getAttribute("aria-current")).toBe(
						"page",
					);
					fireEvent.click(bar.getByRole("link", { name: "Home" }));
					yield* Effect.promise(() =>
						waitFor(() => expect(view.router.state.location.pathname).toBe("/home")),
					);
					fireEvent.click(bar.getByRole("button", { name: "Search" }));
					yield* Effect.promise(() => screen.findByRole("dialog", { name: "Command center" }));
				}),
			),
		testTimeout,
	);

	it.live(
		"edits navigation on its own screen without the bar",
		() =>
			compact(() =>
				Effect.gen(function* () {
					const view = mountView(
						["/home", "/navigation?section=add"],
						makeApplication(arrangement),
					);
					yield* Effect.promise(() => screen.findByRole("heading", { name: "Edit navigation" }));
					yield* Effect.promise(() => screen.findByRole("button", { name: "Add Global View" }));
					expect(screen.queryByTestId("phone-bar")).toBeNull();

					fireEvent.click(screen.getByRole("button", { name: "Cancel navigation changes" }));
					yield* Effect.promise(() =>
						waitFor(() => expect(view.router.state.location.pathname).toBe("/home")),
					);
					yield* Effect.promise(() => screen.findByTestId("phone-bar"));
				}),
			),
		testTimeout,
	);
});
