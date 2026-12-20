import { describe, expect, it } from "bun:test";

import { Result } from "effect";

import {
	pluginSavedViewReferenceRecipe,
	savedViewRecordRecipe,
	savedViewRecordsRecipe,
	savedViewReferenceArguments,
} from "./saved-view-records";
import { bindRecipe, requireRowsQuery, rowsResponse } from "./test-utils";

const pageInfo = { limit: 2, hasMore: false, nextCursor: null };

describe("saved-view record recipes", () => {
	it("filters the page by visibility and owning plugin", () => {
		const query = requireRowsQuery(
			bindRecipe(savedViewRecordsRecipe, {
				limit: 7,
				after: "cursor",
				includeHidden: false,
				pluginId: "fixture-owner",
			}).document.queries.savedViews,
		);

		expect(query.output.pagination).toEqual({ limit: 7, after: "cursor" });
		expect(query.where).toMatchObject({
			predicates: [
				{
					type: "or",
					predicates: [
						{ left: { value: false }, right: { value: true } },
						{ right: { value: false }, left: { field: "isHidden" } },
					],
				},
				{ left: { field: "pluginId" }, right: { value: "fixture-owner" } },
			],
		});
	});

	it("prepares optional detail with cardinality limit two", () => {
		const query = requireRowsQuery(
			bindRecipe(
				savedViewRecordRecipe,
				savedViewReferenceArguments({ kind: "kernel", slug: "view-one" }),
			).document.queries.savedView,
		);

		expect(query.output.pagination).toEqual({ limit: 2 });
		expect(query.where).toMatchObject({
			predicates: [
				{ right: { value: "kernel" } },
				{
					type: "or",
					predicates: [
						{ predicates: [{ right: { value: "kernel" } }, { right: { value: "view-one" } }] },
						{},
					],
				},
			],
		});
	});

	it("resolves a plugin saved-view reference by package ID and slug", () => {
		const recipe = bindRecipe(pluginSavedViewReferenceRecipe, {
			slug: "all-books",
			packageId: "ryot/media",
		});
		const query = requireRowsQuery(recipe.document.queries.savedView);

		expect(query.output.pagination).toEqual({ limit: 2 });
		expect(query.where).toMatchObject({
			predicates: [
				{ left: { field: "packageId" }, right: { value: "ryot/media" } },
				{ left: { field: "slug" }, right: { value: "all-books" } },
			],
		});
		const reference = { kind: "plugin", slug: "all-books", pluginId: "media-id" };
		const response = rowsResponse("savedView", [{ reference }], pageInfo);
		expect(Result.getOrThrow(recipe.decode(response))).toEqual<unknown>(reference);
		expect(Result.getOrThrow(recipe.decode(rowsResponse("savedView", [], pageInfo)))).toBeNull();
	});
});
