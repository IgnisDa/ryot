import { describe, expect, it } from "bun:test";

import { Result } from "@ryot-io/plugin-kit/effect";
import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";
import { savedViewDataSourceAccess, validateRyotQLDocument } from "@ryot-io/ryotql/validator";
import { anything, arrayContaining, objectContaining } from "@ryot-io/testing/matchers";

import {
	collectionRecommendationSourcesRecipe,
	trendingLatestMediaRecipe,
} from "./discovery-recipes";

const page = (items: readonly unknown[], limit: number) =>
	rowsResult(items, { limit, hasMore: false, nextCursor: null });

describe("trending latest media recipe", () => {
	it("validates the document", () => {
		const recipe = bindRecipe(trendingLatestMediaRecipe({ reference: { kind: "self" } }), {
			limit: 20,
			after: "cursor",
		});
		expect(validateRyotQLDocument(recipe.document, savedViewDataSourceAccess).error).toBeNull();
	});

	it("keys the latest batch on each row's schema and interleaves by rank", () => {
		const query = bindRecipe(trendingLatestMediaRecipe({ reference: { kind: "self" } }), {
			limit: 20,
		}).document.queries["trending"];
		if (query?.output.type !== "rows" || query.where?.type !== "and") {
			throw new Error("Expected the filtered trending rows query");
		}

		expect(query.where.predicates).toContainEqual<unknown>(
			objectContaining({
				right: objectContaining({
					type: "aggregate",
					aggregation: { expr: anything(), function: "maximum" },
					query: objectContaining({
						where: objectContaining({
							predicates: arrayContaining([
								{
									operator: "eq",
									type: "comparison",
									right: {
										type: "column",
										field: "entitySchemaSlug",
										tableAlias: "trendingEntity",
									},
									left: {
										type: "column",
										field: "entitySchemaSlug",
										tableAlias: "latestTrendingEntity",
									},
								},
							]),
						}),
					}),
				}),
			}),
		);
		expect(query.output.orderBy.map(({ expr, direction }) => [direction, expr.type])).toEqual([
			["asc", "cast"],
			["asc", "column"],
			["asc", "column"],
		]);
	});
});

const sources = (count: number) => ({ type: "aggregate", items: [{ count }] });

describe("collection recommendations recipes", () => {
	it("reports a missing collection and counts suggesting members", () => {
		const recipe = bindRecipe(
			collectionRecommendationSourcesRecipe({ reference: { kind: "self" } }),
			{ collectionId: "col" },
		);
		expect(
			Result.getOrThrow(recipe.decode({ data: { sources: sources(0), collection: page([], 2) } })),
		).toBeNull();
		expect(
			Result.getOrThrow(
				recipe.decode({
					data: { sources: sources(3), collection: page([{ id: "col", name: "Shelf" }], 2) },
				}),
			),
		).toMatchObject({ id: "col", name: "Shelf", sourceCount: 3 });
	});
});
