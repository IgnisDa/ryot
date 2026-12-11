import { expect } from "bun:test";

import { PluginId, PluginPackageId, PublicationId } from "@ryot-io/contract/schema/brands";
import { testCatalog } from "@ryot-io/plugin-client-sdk/testing";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { ServerOrigin } from "#/api/origin";
import { makePublicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";

import { PublicationsManager } from "./manager";

const pageInfo = { limit: 100, hasMore: false, nextCursor: null };

const catalogEntry = (slug: string, scope: "user" | "system", hasRootRoute: boolean) => ({
	scope,
	hasRootRoute,
	sortOrder: 0,
	icon: "puzzle",
	isHidden: false,
	homeSavedView: null,
	clientEntities: null,
	assistantStarters: null,
	health: "ready" as const,
	contentHash: `${slug}-hash`,
	pluginId: PluginId.make(slug),
	installationId: `${slug}-installation`,
	name: { namespace: slug, key: "plugin.name" },
	packageId: PluginPackageId.make(`test/${slug}`),
});
const catalog: PluginClientCatalog = [
	catalogEntry("media", "system", true),
	catalogEntry("tracker", "user", true),
	catalogEntry("importer", "system", false),
];
const trackerRoute = {
	path: "/",
	scope: "user",
	kind: "plugin-route",
	packageId: "test/tracker",
} as const;
const sharedTracker = {
	revision: 2,
	revokedAt: null,
	icon: "file-text",
	description: null,
	title: "My tracker",
	id: "publication-1",
	showOwnerName: false,
	links: { pageInfo, items: [] },
	createdAt: "2026-11-01T00:00:00.000Z",
	updatedAt: "2026-11-01T00:00:00.000Z",
	definition: {
		mode: "live",
		page: trackerRoute,
		visitorParameters: ["range"],
		arguments: { range: "week" },
	},
};

const mountManager = (requests: unknown[], publications: readonly unknown[] = []) =>
	mountHostedTestScreen(
		<PublicationsManager
			disabled={false}
			catalog={catalog}
			serverUrl={ServerOrigin.make("https://ryot.example")}
		/>,
		{
			catalogs: [
				testCatalog("media", { "plugin.name": "Media" }),
				testCatalog("tracker", { "plugin.name": "Tracker" }),
				testCatalog("importer", { "plugin.name": "Importer" }),
			],
			query: (request) => {
				const { queries } = bindTestRequest(request);
				expect(Object.keys(queries)).toEqual(["publications"]);
				return Effect.succeed({
					data: { publications: { pageInfo, type: "rows", items: publications } },
				});
			},
			layer: makePublicationsApi({
				status: () => Effect.succeed({ status: "ready" }),
				create: (_scope, request) =>
					Effect.sync(() => {
						requests.push(request.payload);
						return { revision: 1, publicationId: PublicationId.make("publication") };
					}),
				republish: (_scope, request) =>
					Effect.sync(() => {
						requests.push(request.payload);
						return { revision: 3, publicationId: PublicationId.make("publication-1") };
					}),
			}),
		},
	);

const choose = (name: string) =>
	Effect.gen(function* () {
		const option = yield* Effect.promise(() => screen.findByRole("option", { name }));
		fireEvent.pointerDown(option, { pointerType: "mouse" });
		fireEvent.click(option);
	});

const openScreenPicker = Effect.gen(function* () {
	fireEvent.click(
		yield* Effect.promise(() => screen.findByRole("button", { name: "New shared page" })),
	);
	fireEvent.click(yield* Effect.promise(() => screen.findByRole("combobox", { name: /^Screen:/ })));
});

const chooseTracker = Effect.gen(function* () {
	yield* choose("Tracker");
	fireEvent.change(yield* Effect.promise(() => screen.findByRole("textbox", { name: "Title" })), {
		target: { value: "My tracker" },
	});
});

it.live(
	"shares the main screen of a plugin that has one",
	() =>
		Effect.gen(function* () {
			const requests: unknown[] = [];
			const view = mountManager(requests);
			try {
				yield* openScreenPicker;
				yield* Effect.promise(() => screen.findByRole("option", { name: "Tracker" }));
				expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
					"Media",
					"Tracker",
				]);
				yield* chooseTracker;
				fireEvent.click(screen.getByRole("button", { name: "Publish" }));
				yield* Effect.promise(() => screen.findByRole("button", { name: "New shared page" }));
				expect(requests).toEqual([
					{
						mode: "live",
						arguments: {},
						icon: "file-text",
						description: null,
						page: trackerRoute,
						title: "My tracker",
						showOwnerName: false,
						visitorParameters: [],
					},
				]);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"publishes a snapshot of a plugin's main screen",
	() =>
		Effect.gen(function* () {
			const requests: unknown[] = [];
			const view = mountManager(requests);
			try {
				yield* openScreenPicker;
				yield* chooseTracker;
				fireEvent.click(screen.getByRole("combobox", { name: /^Mode:/ }));
				yield* choose("Snapshot");
				expect(screen.getByText(/Saves a copy of the page as it is now/)).toBeDefined();
				fireEvent.click(screen.getByRole("button", { name: "Publish" }));
				yield* Effect.promise(() => screen.findByRole("button", { name: "New shared page" }));
				expect(requests).toEqual([
					{
						arguments: {},
						mode: "snapshot",
						icon: "file-text",
						description: null,
						page: trackerRoute,
						title: "My tracker",
						showOwnerName: false,
						visitorParameters: [],
					},
				]);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"republishes a shared plugin screen with the values it was shared with",
	() =>
		Effect.gen(function* () {
			const requests: unknown[] = [];
			const view = mountManager(requests, [sharedTracker]);
			try {
				fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Edit" })));
				yield* Effect.promise(() => screen.findByRole("combobox", { name: /^Screen: Tracker/ }));
				fireEvent.click(screen.getByRole("button", { name: "Save and republish" }));
				yield* Effect.promise(() => screen.findByRole("button", { name: "New shared page" }));
				expect(requests).toEqual([
					{
						mode: "live",
						icon: "file-text",
						description: null,
						page: trackerRoute,
						title: "My tracker",
						showOwnerName: false,
						visitorParameters: ["range"],
						arguments: { range: "week" },
						publicationId: "publication-1",
					},
				]);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);
