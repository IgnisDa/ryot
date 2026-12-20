import { describe, expect, it } from "bun:test";

import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";

import { audiobookRecipes } from "./audiobook-recipes";

const OVERVIEW_RECIPE = bindRecipe(
	audiobookRecipes.overviewRecipe({ reference: { kind: "self" } }),
	{ entityId: "audiobook-1" },
);
const singleRows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(items, { limit: 1, hasMore: false, nextCursor: null });
describe("media audiobook query recipes", () => {
	it("reaches the series from the group side of audiobook-group-to-audiobook", () => {
		expect(OVERVIEW_RECIPE.document.queries["groups"]?.where).toMatchObject({
			predicates: [
				{
					predicates: [
						{ right: { type: "literal", value: "audiobook-group" } },
						{
							left: { field: "entitySchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
				{
					type: "exists",
					query: {
						where: {
							predicates: [
								{},
								{},
								{
									predicates: [
										{ right: { type: "literal", value: "audiobook-group-to-audiobook" } },
										{
											left: { field: "relationshipSchemaPluginId" },
											right: { type: "pluginId", reference: { kind: "self" } },
										},
									],
								},
							],
						},
					},
				},
			],
		});
	});

	it("decodes the unlinked creators alongside the credits", () => {
		expect(
			OVERVIEW_RECIPE.decode({
				data: {
					groups: singleRows([]),
					people: singleRows([]),
					companies: singleRows([]),
					recommendations: singleRows([]),
					creators: singleRows([
						{ unlinkedCreators: [{ name: "Nia Voice", roleCode: "narrator" }] },
					]),
				},
			}),
		).toMatchObject({
			success: { creators: { unlinkedCreators: [{ name: "Nia Voice", roleCode: "narrator" }] } },
		});
	});
});
