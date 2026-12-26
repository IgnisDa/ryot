import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";
import type { PluginExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import {
	EntitySchemaSlug,
	PluginId,
	PluginPackageId,
	SavedViewId,
} from "@ryot-io/contract/schema/brands";
import { testCatalog } from "@ryot-io/plugin-client-sdk/testing";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import type { LibrarySearchViewRecord } from "@ryot-io/ryotql-recipes/saved-view-records";
import type { LibrarySearchHit, LibrarySearchResult } from "@ryot-io/ryotql-recipes/saved-views";
import { Effect } from "effect";

import { testTranslate } from "#/modules/i18n/provider.test-support";

import { type LibraryView, libraryViews } from "./views";

export const settings = {
	pageSize: 20,
	tableColumns: null,
	defaultLayout: "grid",
	sourceName: "selection",
	layouts: ["grid", "list"],
	controls: { search: "search" },
	summary: { image: null, subtitle: null },
	subject: {
		entityAlias: "entity",
		schemas: [{ owner: { kind: "kernel" }, slug: EntitySchemaSlug.make("item") }],
	},
} as const;

export const record = (
	id: string,
	overrides: Partial<LibrarySearchViewRecord> & {
		readonly settings?: LibrarySearchViewRecord["settings"];
	} = {},
): LibrarySearchViewRecord => ({
	settings,
	icon: "list",
	packageId: null,
	findsSimilar: true,
	name: `View ${id}`,
	id: SavedViewId.make(id),
	reference: { slug: id, kind: "kernel" },
	...overrides,
});

export const t = testTranslate([testCatalog("plugin-1", { "plugin.name": "Fixture" })]);

const catalog: PluginClientCatalog = [
	{
		sortOrder: 0,
		icon: "puzzle",
		scope: "system",
		health: "ready",
		isHidden: false,
		dataAllowed: true,
		gettingStarted: [],
		createRoutes: null,
		contentHash: "hash",
		hasRootRoute: false,
		assistantStarters: null,
		activationId: "activation",
		installationId: "installation-1",
		pluginId: PluginId.make("plugin-1"),
		packageId: PluginPackageId.make("test/plugin-1"),
		name: { key: "plugin.name", namespace: "plugin-1" },
	},
	{
		sortOrder: 1,
		icon: "puzzle",
		isHidden: true,
		scope: "system",
		health: "ready",
		dataAllowed: true,
		gettingStarted: [],
		createRoutes: null,
		contentHash: "hash",
		hasRootRoute: false,
		assistantStarters: null,
		activationId: "activation",
		installationId: "installation-2",
		pluginId: PluginId.make("plugin-2"),
		packageId: PluginPackageId.make("test/plugin-2"),
		name: { key: "plugin.name", namespace: "plugin-2" },
	},
];

const destination = (
	key: string,
	overrides: Partial<ApplicationDestination> = {},
): ApplicationDestination => ({
	key,
	slug: key,
	name: key,
	search: [],
	icon: "list",
	kind: "view",
	packageId: null,
	href: `/v/k/${key}`,
	installationId: null,
	...overrides,
});

export const destinationCatalog: readonly ApplicationDestination[] = [
	destination("queue", { name: "Queue" }),
	destination("favorites", {
		href: "/e/col-1",
		icon: "layers-3",
		name: "Favorites",
		kind: "collection",
		search: ["collection"],
	}),
	destination("fixture", {
		name: "Fixture",
		kind: "overview",
		search: ["pokemon"],
		href: "/p/test/plugin-1",
		installationId: "installation-1",
		packageId: PluginPackageId.make("test/plugin-1"),
	}),
	destination("view-a", { name: "View a", href: "/v/k/a" }),
	destination("items", { name: "Items", search: ["item"] }),
];

export const scopeSources = { plugins: catalog, destinations: destinationCatalog };

export const hit = (
	name: string,
	rank = 2,
	extra: Partial<LibrarySearchHit> = {},
): LibrarySearchHit => ({
	rank,
	name,
	image: null,
	subtitle: null,
	entityId: `id-${name}`,
	...extra,
});

export const searchResult = (...hits: readonly LibrarySearchHit[]): LibrarySearchResult => ({
	hits,
	total: hits.length,
});

export const views = (): readonly LibraryView[] =>
	libraryViews([record("a"), record("b")], t, scopeSources);

export const libraryTransport =
	<Failure>(read: () => Effect.Effect<LibrarySearchResult, Failure>, similar = searchResult()) =>
	(request: PluginExecutionRequest) =>
		(request.source.kind === "savedView" && request.source.query === "librarySimilar"
			? Effect.succeed(similar)
			: read()
		).pipe(
			Effect.map((result) =>
				request.source.kind === "savedView" && request.source.result === "count"
					? { data: { librarySearch: { type: "aggregate", items: [{ count: result.total }] } } }
					: {
							data: {
								[request.source.kind === "savedView" ? request.source.query : ""]: {
									type: "rows",
									items: result.hits.map((item) => ({
										...item,
										subtitle: item.subtitle?.value ?? null,
									})),
									pageInfo: {
										limit: 8,
										hasMore: result.total > result.hits.length,
										nextCursor: result.total > result.hits.length ? "next" : null,
									},
								},
							},
						},
			),
		);
