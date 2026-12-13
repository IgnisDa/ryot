import { describe, expect } from "bun:test";

import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime } from "effect";

import { KernelApiTestLayer } from "#/api/ports.test-layer";
import { createBackInterceptors } from "#/modules/navigation/back-interceptors";
import { pluginBridgeServicesTestLayer } from "#/modules/pages/bridge/services.test-layer";
import { makePluginCatalogEventsTestLayer } from "#/modules/plugins/catalog/events.test-layer";
import { makePluginCatalog } from "#/modules/plugins/catalog/service.test-layer";
import { ClientStorage } from "#/persistence/storage";
import { getRouter } from "#/router";
import {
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
	theme,
} from "#/routes/-route-fixtures";

const journal: TrackerDefinition = {
	revision: 1,
	id: "journal",
	retired: false,
	name: "Journal",
	hintFieldId: null,
	entryName: "Note",
	itemName: "Subject",
	itemTypeId: "type-1",
	fields: [{ id: "a", name: "A", options: [], kind: "text", maximum: null, retired: false }],
};

const mountView = (entry: string) => {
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
			makePublicApiStub(),
			KernelApiTestLayer,
			makeApplicationRouteStubs({
				trackers: () => Effect.succeed([journal]),
				trackerPage: () =>
					Effect.succeed({
						items: [],
						entries: [],
						previous: null,
						nextItems: null,
						nextEntries: null,
						definition: journal,
					}),
			}),
			pluginMessages(),
			PagesApiRouteStubs,
			ClientPageSessionsRouteStubs,
			makePluginCatalogEventsTestLayer().layer,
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
		createMemoryHistory({ initialEntries: [entry] }),
	);
	const view = render(<RouterProvider router={router} />);
	return { ...view, router };
};

const compact = <A, E, R>(test: () => Effect.Effect<A, E, R>) => {
	const restore = stubCompactMatchMedia();
	return Effect.suspend(test).pipe(Effect.ensuring(Effect.sync(restore)));
};

describe("trackers on a phone", () => {
	it.live(
		"starts a new tracker from the list",
		() =>
			compact(() =>
				Effect.gen(function* () {
					const view = mountView("/trackers");
					yield* Effect.promise(() => screen.findByRole("heading", { name: "Trackers" }));
					const create = yield* Effect.promise(() =>
						screen.findByRole("link", { name: "New tracker" }),
					);
					fireEvent.click(create);
					yield* Effect.promise(() =>
						waitFor(() => expect(view.router.state.location.pathname).toBe("/trackers/new")),
					);
					view.unmount();
				}),
			),
		testTimeout,
	);

	it.live(
		"edits a tracker from its page",
		() =>
			compact(() =>
				Effect.gen(function* () {
					const view = mountView("/trackers/journal");
					yield* Effect.promise(() => screen.findByRole("heading", { name: "Journal" }));
					const edit = yield* Effect.promise(() => screen.findByRole("link", { name: "Edit" }));
					fireEvent.click(edit);
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(view.router.state.location.pathname).toBe("/trackers/journal/edit"),
						),
					);
					view.unmount();
				}),
			),
		testTimeout,
	);
});
