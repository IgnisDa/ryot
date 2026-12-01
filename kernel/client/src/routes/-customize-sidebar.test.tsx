import { describe, expect } from "bun:test";

import { PluginId, PluginPackageId } from "@ryot-app/contract/schema/brands";
import { testCatalog } from "@ryot-app/plugin-client-sdk/testing";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime } from "effect";

import { KernelApiTestLayer } from "#/api/ports.test-layer";
import type { AuthService } from "#/modules/auth/service";
import { createBackInterceptors } from "#/modules/navigation/back-interceptors";
import { pluginBridgeServicesTestLayer } from "#/modules/pages/bridge/services.test-layer";
import { makePluginCatalogEventsTestLayer } from "#/modules/plugins/catalog/events.test-layer";
import { PluginCatalogService } from "#/modules/plugins/catalog/service";
import { loadedPluginCatalog } from "#/modules/plugins/catalog/service.test-layer";
import type { CustomizeSidebarService } from "#/modules/shell/customize/service";
import { ClientStorage } from "#/persistence/storage";
import { getRouter } from "#/router";
import {
	authenticated,
	catalog,
	ClientPageSessionsRouteStubs,
	DeviceRouteStubs,
	i18n,
	ImportsRouteStubs,
	InstanceAdminRouteStubs,
	IntegrationRouteStubs,
	makeAuthStub,
	makeCustomizeStub,
	makePublicApiStub,
	makeStorageStub,
	makeWorkspaceRecorder,
	ManagedAssetRouteStubs,
	NavigationRouteStubs,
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

type SavedPlan = Parameters<CustomizeSidebarService["Service"]["save"]>[1];

const mountView = (
	initialEntry: string,
	saves: SavedPlan[] = [],
	options: {
		readonly catalog?: typeof catalog;
		readonly auth?: Layer.Layer<AuthService>;
		readonly storage?: ClientStorage["Service"];
	} = {},
) => {
	const events = makePluginCatalogEventsTestLayer();
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(
			ProviderAddRouteStubs,
			ImportsRouteStubs,
			IntegrationRouteStubs,
			NotificationChannelRouteStubs,
			NotificationChannelRouteStubs,
			options.auth ?? makeAuthStub(),
			InstanceAdminRouteStubs,
			ServerStub,
			ManagedAssetRouteStubs,
			makePublicApiStub(),
			KernelApiTestLayer,
			pluginMessages(testCatalog("plugin-2", { "plugin.name": "Alternate" })),
			PagesApiRouteStubs,
			ClientPageSessionsRouteStubs,
			events.layer,
			Layer.succeed(PluginCatalogService, {
				load: () => Effect.succeed(loadedPluginCatalog(options.catalog ?? catalog)),
			}),
			DeviceRouteStubs,
			NavigationRouteStubs,
			makeCustomizeStub((_scope, plan) =>
				Effect.sync(() => {
					saves.push(plan);
				}),
			),
			pluginBridgeServicesTestLayer,
		).pipe(
			Layer.provideMerge(OAuthRouteStubs),
			Layer.provideMerge(
				Layer.succeed(ClientStorage, options.storage ?? makeStorageStub("plugin-1")),
			),
		),
	);
	const router = getRouter(
		{ i18n, theme, runtime, backInterceptors: createBackInterceptors() },
		createMemoryHistory({ initialEntries: [initialEntry] }),
	);
	const view = render(<RouterProvider router={router} />);
	return { ...view, router };
};

const openPanel = () =>
	Effect.runPromise(
		Effect.map(
			Effect.promise(() => screen.findByTestId("desktop-sidebar")),
			within,
		),
	);

describe("customize sidebar route", () => {
	it.live(
		"opens read-only for demo sessions",
		() => {
			const restore = stubDesktopMatchMedia();
			const saves: SavedPlan[] = [];
			return Effect.gen(function* () {
				const view = mountView("/customize-sidebar", saves, {
					auth: makeAuthStub({}, { ...authenticated, accessClass: "demo" }),
				});
				const panel = yield* Effect.promise(() => openPanel());

				expect(
					panel.getByText("This operation is unavailable while using the shared demo account."),
				).not.toBeNull();
				expect(
					panel
						.getByRole("switch", { name: "Show Fixture View in sidebar" })
						.hasAttribute("disabled"),
				).toBe(true);
				expect(
					panel.getByRole("button", { name: "Reorder Fixture View" }).hasAttribute("disabled"),
				).toBe(true);
				expect(
					panel.getByRole("button", { name: "Save sidebar changes" }).hasAttribute("disabled"),
				).toBe(true);
				fireEvent.click(panel.getByRole("button", { name: "Save sidebar changes" }));
				expect(saves).toEqual([]);
				expect(view.router.state.location.pathname).toBe("/customize-sidebar");
			}).pipe(Effect.ensuring(Effect.sync(restore)));
		},
		testTimeout,
	);

	it.live(
		"turns the desktop sidebar into the customize panel and drops the nav and account footer",
		() => {
			const restore = stubDesktopMatchMedia();
			return Effect.gen(function* () {
				mountView("/customize-sidebar");
				const panel = yield* Effect.promise(() => openPanel());

				expect(
					panel.getByText("Reorder and choose which workspaces and views appear in your sidebar."),
				).toBeDefined();
				expect(screen.queryByRole("navigation", { name: "Workspace" })).toBeNull();
				expect(screen.getByTestId("desktop-sidebar").getAttribute("class")).toContain("w-100");
			}).pipe(Effect.ensuring(Effect.sync(restore)));
		},
		testTimeout,
	);

	it.live(
		"renders no mobile header or drawer over the customize screen",
		() => {
			const restore = stubCompactMatchMedia();
			return Effect.gen(function* () {
				mountView("/customize-sidebar");
				yield* Effect.promise(() =>
					screen.findByRole("button", { name: "Cancel sidebar customization" }),
				);

				expect(screen.queryByRole("button", { name: "Open navigation" })).toBeNull();
				expect(screen.queryByRole("dialog", { name: "Navigation" })).toBeNull();
			}).pipe(Effect.ensuring(Effect.sync(restore)));
		},
		testTimeout,
	);

	it.live(
		"opens on the section named in the search params",
		() => {
			const restore = stubDesktopMatchMedia();
			return Effect.gen(function* () {
				const view = mountView("/customize-sidebar?section=savedViews");
				yield* Effect.promise(() => openPanel());

				expect(view.router.state.location.search.section).toBe("savedViews");
			}).pipe(Effect.ensuring(Effect.sync(restore)));
		},
		testTimeout,
	);

	it.live(
		"leaves without asking while the draft is clean",
		() => {
			const restore = stubDesktopMatchMedia();
			return Effect.gen(function* () {
				const view = mountView("/customize-sidebar");
				const panel = yield* Effect.promise(() => openPanel());

				fireEvent.click(panel.getByRole("button", { name: "Cancel sidebar customization" }));

				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/p/test/plugin-1")),
				);
				expect(screen.queryByText("Discard sidebar changes?")).toBeNull();
			}).pipe(Effect.ensuring(Effect.sync(restore)));
		},
		testTimeout,
	);

	it.live(
		"asks before discarding a dirty draft and stays put while editing continues",
		() => {
			const restore = stubDesktopMatchMedia();
			return Effect.gen(function* () {
				const view = mountView("/customize-sidebar");
				const panel = yield* Effect.promise(() => openPanel());

				fireEvent.click(panel.getByRole("switch", { name: "Show Fixture View in sidebar" }));
				fireEvent.click(panel.getByRole("button", { name: "Cancel sidebar customization" }));

				yield* Effect.promise(() =>
					screen.findByRole("dialog", { name: "Discard sidebar changes?" }),
				);
				fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));

				yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()));
				expect(view.router.state.location.pathname).toBe("/customize-sidebar");
			}).pipe(Effect.ensuring(Effect.sync(restore)));
		},
		testTimeout,
	);

	// A load started while still on the customize route is the bug the ordering exists to prevent:
	// the navigation that follows aborts it, so the sidebar keeps rendering the order just changed.
	it.live(
		"starts no load until it has left, so the navigation cannot abort the refresh",
		() => {
			const restore = stubDesktopMatchMedia();
			return Effect.gen(function* () {
				const view = mountView("/customize-sidebar");
				const panel = yield* Effect.promise(() => openPanel());
				const loadedAt: string[] = [];
				view.router.subscribe("onBeforeLoad", () =>
					loadedAt.push(view.router.latestLocation.pathname),
				);

				fireEvent.click(panel.getByRole("switch", { name: "Show Fixture View in sidebar" }));
				fireEvent.click(panel.getByRole("button", { name: "Save sidebar changes" }));

				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/p/test/plugin-1")),
				);
				expect(loadedAt).not.toContain("/customize-sidebar");
				expect(loadedAt).toContain("/p/test/plugin-1");
			}).pipe(Effect.ensuring(Effect.sync(restore)));
		},
		testTimeout,
	);

	it.live(
		"saves the plan and leaves once the save succeeds",
		() => {
			const restore = stubDesktopMatchMedia();
			const saves: SavedPlan[] = [];
			return Effect.gen(function* () {
				const view = mountView("/customize-sidebar", saves);
				const panel = yield* Effect.promise(() => openPanel());

				fireEvent.click(panel.getByRole("switch", { name: "Show Fixture View in sidebar" }));
				fireEvent.click(panel.getByRole("button", { name: "Save sidebar changes" }));

				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/p/test/plugin-1")),
				);
				expect(saves).toHaveLength(1);
				expect(saves[0]?.updates.map((update) => update.reference)).toEqual<unknown>([
					{ kind: "plugin", pluginId: "plugin-1", slug: "fixture-view" },
				]);
			}).pipe(Effect.ensuring(Effect.sync(restore)));
		},
		testTimeout,
	);

	it.live(
		"moves to the first enabled workspace after disabling the current workspace",
		() => {
			const restore = stubDesktopMatchMedia();
			const recorder = makeWorkspaceRecorder();
			const primary = catalog[0];
			const alternate = {
				...primary,
				sortOrder: 1,
				installationId: "installation-2",
				pluginId: PluginId.make("plugin-2"),
				packageId: PluginPackageId.make("test/plugin-2"),
				name: { key: "plugin.name", namespace: "plugin-2" },
			};
			return Effect.gen(function* () {
				const view = mountView("/customize-sidebar", [], {
					catalog: [primary, alternate],
					storage: makeStorageStub("plugin-1", recorder),
				});
				const panel = yield* Effect.promise(() => openPanel());

				fireEvent.click(panel.getByRole("switch", { name: "Show Fixture in sidebar" }));
				fireEvent.click(panel.getByRole("button", { name: "Save sidebar changes" }));

				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/p/test/plugin-2")),
				);
				expect(recorder.setCalls.map(({ slug }) => slug)).toEqual(["plugin-2"]);
			}).pipe(Effect.ensuring(Effect.sync(restore)));
		},
		testTimeout,
	);
});
