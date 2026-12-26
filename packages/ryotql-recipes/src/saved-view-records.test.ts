import { describe, expect, it } from "bun:test";

import { savedViewRecordsRecipe } from "./saved-view-records";
import { bindRecipe, requireRowsQuery } from "./test-utils";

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
});
