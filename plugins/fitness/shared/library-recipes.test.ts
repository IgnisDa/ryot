import { expect, it } from "bun:test";

import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import { userFitnessLibraryRecipe } from "./library-recipes";

it("selects the user-owned fitness library and rejects a missing row", () => {
	const recipe = bindRecipe(userFitnessLibraryRecipe({ kind: "self" }), {});
	expect(recipe.document.queries.fitnessLibrary?.where).toEqual({
		type: "and",
		predicates: [
			{
				type: "and",
				predicates: [
					{
						operator: "eq",
						type: "comparison",
						right: { type: "literal", value: "fitness-library" },
						left: { type: "column", field: "entitySchemaSlug", tableAlias: "fitnessLibrary" },
					},
					{
						operator: "eq",
						type: "comparison",
						right: { type: "pluginId", reference: { kind: "self" } },
						left: { type: "column", tableAlias: "fitnessLibrary", field: "entitySchemaPluginId" },
					},
				],
			},
			{
				operator: "eq",
				type: "comparison",
				right: { value: "own", type: "literal" },
				left: { type: "column", field: "ownership", tableAlias: "fitnessLibrary" },
			},
		],
	});
	expect(
		recipe.decode({
			data: {
				fitnessLibrary: {
					items: [],
					type: "rows",
					pageInfo: { limit: 2, hasMore: false, nextCursor: null },
				},
			},
		})._tag,
	).toBe("Failure");
});
