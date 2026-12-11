import { describe, expect, it } from "bun:test";

import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { Result } from "effect";

import { pluginClientCatalogEntry, pluginClientCatalogRecipe } from "./plugin-client-catalog";
import { bindRecipe, requireRowsQuery, rowsResult } from "./test-utils";

const row = {
	sortOrder: 0,
	icon: "puzzle",
	scope: "system",
	health: "ready",
	isHidden: false,
	homeSavedView: null,
	pluginId: "plugin-1",
	packageId: "ryot/other",
	contentHash: "source-hash",
	installationId: "installation-1",
	name: { key: "test.fixture", namespace: "plugin-1" },
} as const;

const pageInfo = { limit: 100, hasMore: false, nextCursor: null };
const response = (items: readonly unknown[]) => ({
	data: {
		installations: rowsResult(items, pageInfo),
		catalog: rowsResult([{ version: "catalog-version" }], { ...pageInfo, limit: 1 }),
	},
});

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

	it("decodes installation rows with the catalog version", () => {
		expect(
			Result.getOrThrow(bindRecipe(pluginClientCatalogRecipe, {}).decode(response([row]))),
		).toEqual<unknown>({ pageInfo, items: [row], version: "catalog-version" });
	});

	it("retains hidden and incompatible installations", () => {
		const hidden = { ...row, isHidden: true };
		const incompatible = { ...row, health: "incompatible", installationId: "installation-2" };
		const decoded = bindRecipe(pluginClientCatalogRecipe, {}).decode(
			response([hidden, incompatible]),
		);

		expect(Result.getOrThrow(decoded).items).toEqual<unknown>([hidden, incompatible]);
	});

	it("rejects an unknown installation health", () => {
		expect(
			Result.isFailure(
				bindRecipe(pluginClientCatalogRecipe, {}).decode(response([{ ...row, health: "unknown" }])),
			),
		).toBe(true);
	});

	it("stamps revision assistant starters with the entry's plugin namespace", () => {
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
			}),
		).toEqual({
			...decoded,
			hasRootRoute: false,
			clientEntities: { item: { createRoute: "/items/new" } },
			assistantStarters: [{ namespace: "plugin-1", key: "assistant.summarize" }],
		});
		expect(
			pluginClientCatalogEntry(decoded, {
				hasRootRoute: true,
				clientEntities: null,
				assistantStarters: null,
			}),
		).toEqual({ ...decoded, hasRootRoute: true, clientEntities: null, assistantStarters: null });
	});
});
