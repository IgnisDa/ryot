import { describe, expect, it } from "bun:test";

import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";

import { pluginClientCatalogEntry, pluginClientCatalogRecipe } from "./plugin-client-catalog";
import { bindRecipe, requireRowsQuery } from "./test-utils";

const row = {
	sortOrder: 0,
	icon: "puzzle",
	scope: "system",
	health: "ready",
	isHidden: false,
	dataAllowed: true,
	pluginId: "plugin-1",
	packageId: "ryot/other",
	contentHash: "source-hash",
	installationId: "installation-1",
	name: { key: "test.fixture", namespace: "plugin-1" },
} as const;

describe("plugin client catalog recipe", () => {
	it("queries one active-plugin page after the supplied cursor and the user's catalog version", () => {
		const { queries } = bindRecipe(pluginClientCatalogRecipe, { after: "cursor" }).document;
		const query = requireRowsQuery(queries.installations);

		expect(query).toMatchObject({
			output: { pagination: { limit: 100, after: "cursor" } },
			from: { alias: "installation", table: "pluginInstallation" },
			joins: [{ type: "inner", table: { alias: "plugin", table: "plugin" } }],
			where: {
				type: "and",
				predicates: [
					{ type: "comparison", right: { type: "literal", value: "active" } },
					{
						type: "comparison",
						right: { value: true, type: "literal" },
						left: { type: "column", field: "hasClient", tableAlias: "plugin" },
					},
				],
			},
		});
		expect(query.output.orderBy).toEqual([
			{
				direction: "asc",
				expr: { type: "column", field: "sortOrder", tableAlias: "installation" },
			},
			{ direction: "asc", expr: { type: "column", field: "packageId", tableAlias: "plugin" } },
			{ direction: "asc", expr: { field: "id", type: "column", tableAlias: "installation" } },
		]);
		expect(requireRowsQuery(queries.catalog)).toMatchObject({
			from: { alias: "user", table: "user" },
			output: { fields: [{ key: "version", expr: { field: "pluginCatalogVersion" } }] },
		});
	});

	it("stamps revision texts with the entry's plugin namespace", () => {
		const decoded = {
			...row,
			pluginId: PluginId.make("plugin-1"),
			packageId: PluginPackageId.make("ryot/other"),
		};

		expect(
			pluginClientCatalogEntry(decoded, {
				hasRootRoute: false,
				assistantStarters: [{ key: "assistant.summarize" }],
				clientEntities: { item: { createRoute: "/items/new" } },
				gettingStarted: {
					add: {
						sortOrder: 1,
						opens: { kind: "trackers" },
						title: { key: "start.add.title" },
						action: { key: "start.add.action" },
						completedBy: { kind: "entity", schemaSlug: "item" },
					},
				},
			}),
		).toEqual({
			...decoded,
			hasRootRoute: false,
			clientEntities: { item: { createRoute: "/items/new" } },
			assistantStarters: [{ namespace: "plugin-1", key: "assistant.summarize" }],
			gettingStarted: [
				{
					slug: "add",
					sortOrder: 1,
					opens: { kind: "trackers" },
					completedBy: { kind: "entity", schemaSlug: "item" },
					title: { namespace: "plugin-1", key: "start.add.title" },
					action: { namespace: "plugin-1", key: "start.add.action" },
				},
			],
		});
		expect(
			pluginClientCatalogEntry(decoded, {
				hasRootRoute: true,
				clientEntities: null,
				gettingStarted: null,
				assistantStarters: null,
			}),
		).toEqual({
			...decoded,
			hasRootRoute: true,
			gettingStarted: [],
			clientEntities: null,
			assistantStarters: null,
		});
	});
});
