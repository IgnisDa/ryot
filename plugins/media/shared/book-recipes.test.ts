import { describe, expect, it } from "bun:test";

import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";

import { bookRecipes } from "./book-recipes";

const OVERVIEW_RECIPE = bindRecipe(bookRecipes.overviewRecipe({ reference: { kind: "self" } }), {
	entityId: "book-1",
});

const singleRows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(items, { limit: 1, hasMore: false, nextCursor: null });
describe("media book query recipes", () => {
	it("reaches the series from the group side of book-group-to-book", () => {
		expect(OVERVIEW_RECIPE.document.queries["groups"]?.where).toMatchObject({
			predicates: [
				{
					predicates: [
						{ right: { type: "literal", value: "book-group" } },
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
										{ right: { type: "literal", value: "book-group-to-book" } },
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
		const overviewData = {
			groups: singleRows([]),
			people: singleRows([]),
			companies: singleRows([]),
			recommendations: singleRows([]),
		};

		expect(
			OVERVIEW_RECIPE.decode({
				data: {
					...overviewData,
					creators: singleRows([
						{
							unlinkedCreators: [
								{ roleCode: "author", name: "Ann Author" },
								{ name: "Pan Press", roleCode: "publisher" },
							],
						},
					]),
				},
			}),
		).toMatchObject({
			success: {
				creators: {
					unlinkedCreators: [
						{ roleCode: "author", name: "Ann Author" },
						{ name: "Pan Press", roleCode: "publisher" },
					],
				},
			},
		});
		expect(
			OVERVIEW_RECIPE.decode({
				data: {
					...overviewData,
					creators: singleRows([{ unlinkedCreators: [{ name: "Ann", roleCode: "editor" }] }]),
				},
			})._tag,
		).toBe("Failure");
	});
});
