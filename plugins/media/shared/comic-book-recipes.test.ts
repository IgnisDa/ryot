import { describe, expect, it } from "bun:test";

import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import { comicBookRecipes } from "./comic-book-recipes";

describe("media comic book query recipes", () => {
	it("reaches the series from the group side of comic-book-group-to-comic-book", () => {
		const overview = bindRecipe(comicBookRecipes.overviewRecipe({ reference: { kind: "self" } }), {
			entityId: "comic-book-1",
		});

		expect(overview.document.queries["groups"]?.where).toMatchObject({
			predicates: [
				{
					predicates: [
						{ right: { type: "literal", value: "comic-book-group" } },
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
										{ right: { type: "literal", value: "comic-book-group-to-comic-book" } },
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
});
