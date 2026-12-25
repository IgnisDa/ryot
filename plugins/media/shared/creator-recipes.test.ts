import { describe, expect, it } from "bun:test";

import type { RyotQLDocument as ImportedRyotQLDocument } from "@ryot-io/contract/modules/ryotql/language";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import type { Recipe } from "@ryot-io/plugin-kit/ryotql";
import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";

import { creatorFixtureRecipes, creatorPlainFixtureRecipes } from "../tests/client/creator/recipes";

const OVERVIEW_INPUT = { creditLimit: 12, entityId: "creator-1" };
const OVERVIEW_RECIPE = bindRecipe(
	creatorFixtureRecipes.overviewRecipe({ reference: { kind: "self" } }),
	{ entityId: { ...OVERVIEW_INPUT, reference: { kind: "self" } }.entityId },
);
const rowsQuery = (
	recipe: { document: ImportedRyotQLDocument; decode: Recipe<unknown, PropertySchema>["decode"] },
	name: string,
) => {
	const query = recipe.document.queries[name];
	if (query?.output.type !== "rows") {
		throw new Error(`Expected the ${name} rows query`);
	}
	return { ...query, output: query.output };
};
const creditInclude = (
	recipe: { document: ImportedRyotQLDocument; decode: Recipe<unknown, PropertySchema>["decode"] },
	slug: string,
) => {
	const include = rowsQuery(recipe, "credits").output.include?.find(({ key }) => key === slug);
	if (include === undefined) {
		throw new Error(`Expected the ${slug} credit include`);
	}
	return include;
};
const creditKeys = (
	recipe: { document: ImportedRyotQLDocument; decode: Recipe<unknown, PropertySchema>["decode"] },
	slug: string,
) => creditInclude(recipe, slug).fields.map((field) => ("key" in field ? field.key : null));
describe("media creator recipes", () => {
	it("correlates movie credits to the requested creator and filters restricted movies", () => {
		const credits = rowsQuery(OVERVIEW_RECIPE, "credits");

		expect(credits.where).toMatchObject({
			predicates: [
				{
					predicates: [
						{ right: { type: "literal", value: "creator" } },
						{
							left: { field: "entitySchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
				{ right: { type: "literal", value: "creator-1" } },
			],
		});
		const movie = creditInclude(OVERVIEW_RECIPE, "movie");

		expect(movie).toMatchObject({
			limit: 12,
			from: { table: "entity", alias: "creatorCredit3" },
			joins: [
				{
					type: "inner",
					on: {
						right: { field: "id", tableAlias: "creatorCredit3" },
						left: { field: "targetEntityId", tableAlias: "creatorCreditRelationship3" },
					},
				},
			],
			where: {
				predicates: [
					{ right: { value: "movie", type: "literal" } },
					{ type: "isNull", expr: { field: "restriction", tableAlias: "creatorCredit3" } },
					{
						left: { field: "entitySchemaPluginId" },
						right: { field: "entitySchemaPluginId", tableAlias: "creatorCreditCreator" },
					},
					{
						left: { field: "relationshipSchemaPluginId" },
						right: { field: "entitySchemaPluginId", tableAlias: "creatorCreditCreator" },
					},
					{
						right: { field: "id", type: "column", tableAlias: "creatorCreditCreator" },
						left: { field: "sourceEntityId", tableAlias: "creatorCreditRelationship3" },
					},
					{ right: { type: "literal", value: "creator-to-movie" } },
				],
			},
		});
	});

	it("orders media credits newest first and group credits by name, never by date", () => {
		expect(creditInclude(OVERVIEW_RECIPE, "movie").orderBy).toMatchObject([
			{ direction: "desc", expr: { type: "cast", expr: { path: ["publishYear"] } } },
			{ direction: "desc", expr: { type: "cast", expr: { path: ["publishDate"] } } },
			{ direction: "asc", expr: { field: "name" } },
			{ direction: "asc", expr: { field: "id" } },
		]);
		const group = creditInclude(OVERVIEW_RECIPE, "video-game-group");
		expect(group.orderBy).toMatchObject([
			{ direction: "asc", expr: { field: "name" } },
			{ direction: "asc", expr: { field: "id" } },
		]);
		expect(JSON.stringify(group)).not.toContain("publish");
	});

	it("selects the character only when configured and only on media targets", () => {
		const creditFieldKeys = ["id", "name", "image", "order", "roles", "roleCodes"];

		expect(creditKeys(OVERVIEW_RECIPE, "movie")).toEqual([
			...creditFieldKeys,
			"populationStatus",
			"translationStatus",
			"relatedPopulationStatus",
			"isInMediaLibrary",
			"duration",
			"publishDate",
			"publishYear",
			"character",
			"isGuest",
			"isUncredited",
			"creditKinds",
			"departments",
		]);
		expect(creditKeys(OVERVIEW_RECIPE, "music-group")).not.toContain("character");
		expect(
			creditKeys(
				bindRecipe(creatorPlainFixtureRecipes.overviewRecipe({ reference: { kind: "self" } }), {
					entityId: { ...OVERVIEW_INPUT, reference: { kind: "self" } }.entityId,
				}),
				"movie",
			),
		).not.toContain("character");
	});

	it("decodes a missing creator as an empty page for every credit target", () => {
		const overview = OVERVIEW_RECIPE.decode({
			data: { credits: rowsResult([], { limit: 1, hasMore: false, nextCursor: null }) },
		});

		expect(overview).toMatchObject({
			success: {
				movie: { items: [], pageInfo: { hasMore: false } },
				"video-game-group": { items: [], pageInfo: { hasMore: false } },
			},
		});
	});
});
