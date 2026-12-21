import { describe, expect, it } from "bun:test";

import { integrationsRecipe } from "./integrations";
import { bindRecipe, requireRowsQuery } from "./test-utils";

describe("integration recipes", () => {
	it("filters by provider and explicit enabled state with stable paging", () => {
		const query = requireRowsQuery(
			bindRecipe(integrationsRecipe, {
				limit: 7,
				after: "cursor",
				isDisabled: false,
				provider: "provider-1",
			}).document.queries.integrations,
		);

		expect(query.output.pagination).toEqual({ limit: 7, after: "cursor" });
		expect(query.where).toMatchObject({
			predicates: [
				{ left: { field: "provider" }, right: { value: "provider-1" } },
				{ right: { value: false }, left: { field: "isDisabled" } },
			],
		});
		expect(query.output.orderBy).toEqual([
			{
				direction: "desc",
				expr: { type: "column", field: "createdAt", tableAlias: "integration" },
			},
			{ direction: "desc", expr: { field: "id", type: "column", tableAlias: "integration" } },
		]);
	});
});
