import { describe, expect, it } from "bun:test";

import {
	EntityId,
	PluginId,
	PluginPackageId,
	PluginRevisionId,
	SavedViewId,
} from "@ryot-io/contract/schema/brands";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";

import { testMessage } from "#/modules/i18n/provider.test-support";
import {
	pluginDraftLocation,
	pluginDraftPreviewHref,
	toGlobalHref,
	toNavigationRequest,
	toPluginLocation,
	validatePluginLocation,
} from "#/modules/plugins/catalog/location";

const catalog: PluginClientCatalog = [
	{
		sortOrder: 0,
		icon: "puzzle",
		scope: "system",
		health: "ready",
		isHidden: false,
		homeSavedView: null,
		hasRootRoute: false,
		clientEntities: null,
		contentHash: "source",
		assistantStarters: null,
		name: testMessage("Owner"),
		installationId: "installation",
		pluginId: PluginId.make("owner"),
		packageId: PluginPackageId.make("test/owner"),
	},
];

const route = (packageId: string) => ({
	mode: "push" as const,
	type: "navigate" as const,
	target: {
		path: "/items/1",
		kind: "plugin-route" as const,
		search: "tab=stats&path=ignored",
		packageId: PluginPackageId.make(packageId),
	},
});

describe("plugin logical locations", () => {
	it("maps the real global route and search to a document location", () => {
		expect(
			toPluginLocation(
				PluginPackageId.make("test/fixture"),
				"/p/test/fixture/details/1",
				"?tab=stats",
			),
		).toEqual({ kind: "route", path: "/details/1", search: "tab=stats" });
	});

	it("builds global hrefs from explicit targets", () => {
		expect(
			toGlobalHref(
				{
					path: "/items",
					search: "q=sample",
					kind: "plugin-route",
					packageId: PluginPackageId.make("ryot/fixture"),
				},
				catalog,
			),
		).toBe("/p/ryot/fixture/items?q=sample");
		expect(toGlobalHref({ kind: "entity", entityId: EntityId.make("entity/1") }, catalog)).toBe(
			"/e/entity%2F1",
		);
		expect(
			toGlobalHref(
				{
					kind: "saved-view",
					reference: { kind: "custom", savedViewId: SavedViewId.make("view/1") },
				},
				catalog,
			),
		).toBe("/v/c/view%2F1");
		expect(
			toGlobalHref({ kind: "saved-view", reference: { slug: "same", kind: "kernel" } }, catalog),
		).toBe("/v/k/same");
		expect(
			toGlobalHref(
				{
					kind: "saved-view",
					reference: { slug: "same", kind: "plugin", pluginId: PluginId.make("owner") },
				},
				catalog,
			),
		).toBe("/v/p/test/owner/same");
	});

	it("does not infer a plugin owner from the active caller", () => {
		expect(
			toNavigationRequest(
				{
					mode: "replace",
					type: "navigate",
					target: {
						search: "",
						path: "/items",
						kind: "plugin-route",
						packageId: PluginPackageId.make("ryot/fixture"),
					},
				},
				catalog,
			),
		).toEqual({ replace: true, href: "/p/ryot/fixture/items" });
	});

	it("navigates a kernel page target to its kernel route", () => {
		expect(
			toNavigationRequest(
				{ mode: "push", type: "navigate", target: { kind: "kernel-page", page: "import-data" } },
				catalog,
			),
		).toEqual({ replace: false, href: "/settings/import-data" });
		expect(
			toNavigationRequest(
				{ mode: "push", type: "navigate", target: { kind: "kernel-page", page: "preferences" } },
				catalog,
			),
		).toEqual({ replace: false, href: "/settings/preferences" });
	});

	it("rejects route traversal and an empty entity ID", () => {
		expect(
			validatePluginLocation({ search: "", kind: "route", path: "/../settings" }),
		).toBeUndefined();
		expect(
			toNavigationRequest(
				{ mode: "push", type: "navigate", target: { kind: "entity", entityId: EntityId.make("") } },
				catalog,
			),
		).toBeUndefined();
	});

	it("resolves plugin preferences against the current workspace installation", () => {
		const target = {
			kind: "plugin-preferences" as const,
			packageId: PluginPackageId.make("test/owner"),
		};
		expect(toNavigationRequest({ target, mode: "push", type: "navigate" }, catalog)).toEqual({
			replace: false,
			href: "/settings/plugin-preferences/installation",
		});
		expect(
			toNavigationRequest(
				{ target, mode: "replace", type: "navigate" },
				catalog.map((entry) => ({
					...entry,
					isHidden: true,
					installationId: "another/installation",
				})),
			),
		).toEqual({ replace: true, href: "/settings/plugin-preferences/another%2Finstallation" });
		expect(toNavigationRequest({ target, mode: "push", type: "navigate" }, [])).toBeUndefined();
		expect(toGlobalHref({ kind: "kernel-page", page: "plugin-preferences" }, catalog)).toBe(
			"/settings/plugin-preferences",
		);
	});

	it("keeps navigation to a previewed draft's own routes in its preview", () => {
		const identity = {
			draftRevision: 3,
			pluginId: PluginId.make("draft/1"),
			revisionId: PluginRevisionId.make("revision"),
		};
		const draft = { identity, packageId: PluginPackageId.make("test/draft") };
		const href =
			"/plugin-preview/draft%2F1?path=%2Fitems%2F1&revisionId=revision&draftRevision=3&tab=stats";
		expect(toNavigationRequest(route("test/draft"), catalog, draft)).toEqual({
			href,
			replace: false,
		});
		expect(toNavigationRequest(route("test/other"), catalog, draft)).toEqual({
			replace: false,
			href: "/p/test/other/items/1?tab=stats&path=ignored",
		});
		expect(pluginDraftPreviewHref(identity, { path: "/", search: "" })).toBe(
			"/plugin-preview/draft%2F1?path=%2F&revisionId=revision&draftRevision=3",
		);
		expect(pluginDraftLocation("/items/1", `?${href.split("?")[1]}`)).toEqual({
			kind: "route",
			path: "/items/1",
			search: "tab=stats",
		});
	});
});
