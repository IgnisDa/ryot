import { describe, expect, it } from "bun:test";

import type { RyotQLDocument as ImportedRyotQLDocument } from "@ryot-io/contract/modules/ryotql/language";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import {
	add,
	and,
	castBoolean,
	castNumber,
	coalesce,
	column,
	count,
	eq,
	inArray,
	isNotNull,
	jsonPath,
	literal,
	type Recipe,
	sum,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";

import { bookRecipes } from "./book-recipes";

const OVERVIEW_RECIPE = bindRecipe(bookRecipes.overviewRecipe({ reference: { kind: "self" } }), {
	entityId: "book-1",
});

const singleRows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(items, { limit: 1, hasMore: false, nextCursor: null });
const rowFields = (
	recipe: { document: ImportedRyotQLDocument; decode: Recipe<unknown, PropertySchema>["decode"] },
	name: string,
) => {
	const query = recipe.document.queries[name];
	if (query?.output.type !== "rows") {
		throw new Error(`Expected the ${name} rows query`);
	}
	return query.output.fields;
};
const fieldExpr = (
	recipe: { document: ImportedRyotQLDocument; decode: Recipe<unknown, PropertySchema>["decode"] },
	name: string,
	key: string,
) => {
	const field = rowFields(recipe, name).find((entry) => "key" in entry && entry.key === key);
	if (field === undefined || !("expr" in field)) {
		throw new Error(`Expected the ${key} field`);
	}
	return field.expr;
};
const keys = (
	recipe: { document: ImportedRyotQLDocument; decode: Recipe<unknown, PropertySchema>["decode"] },
	name: string,
) => rowFields(recipe, name).map((field) => ("key" in field ? field.key : null));
describe("media book query recipes", () => {
	it("selects the pages and compilation fields the book schema declares", () => {
		const summary = keys(
			bindRecipe(bookRecipes.summaryRecipe({ reference: { kind: "self" } }), {
				entityId: "book-1",
			}),
			"summary",
		);

		expect(summary.slice(-3)).toEqual(["progressPercent", "pages", "isCompilation"]);
		expect(summary).not.toContain("watchProviders");
		expect(bookRecipes.presentationSource.fields.map(({ key }) => key)).toContain("pages");
	});

	it("reads ready canonical pages, missing coverage and completions without live page metadata", () => {
		const activity = bindRecipe(bookRecipes.activityRecipe({ reference: { kind: "self" } }), {
			entityId: "book-1",
		});

		const event = table("event", "consumptionTotalsEvent");
		const entity = table("entity", "bookActivityEntity");
		const projection = column(event, "projection");
		const scope = and(
			eq(column(event, "entityId"), column(entity, "id")),
			eq(column(event, "eventSchemaPluginId"), column(entity, "entitySchemaPluginId")),
			inArray(
				column(event, "eventSchemaSlug"),
				["progress", "complete", "item-complete", "dropped", "on_hold"].map(literal),
			),
		);
		const ready = and(scope, isNotNull(jsonPath(projection, "contribution")));
		expect(fieldExpr(activity, "totals", "consumedAmount")).toEqual<unknown>(
			sum(
				event,
				add(
					coalesce(
						castNumber(jsonPath(projection, "contribution", "pages", "recorded")),
						literal(0),
					),
					coalesce(
						castNumber(jsonPath(projection, "contribution", "pages", "estimated")),
						literal(0),
					),
				),
				{ where: ready },
			),
		);
		expect(fieldExpr(activity, "totals", "unknownAmountCount")).toEqual<unknown>(
			count(event, {
				where: and(
					ready,
					eq(castBoolean(jsonPath(projection, "contribution", "pages", "missing")), literal(true)),
				),
			}),
		);
		expect(fieldExpr(activity, "totals", "completionCount")).toEqual<unknown>(
			coalesce(
				sum(event, castNumber(jsonPath(projection, "contribution", "titleCompletions")), {
					where: ready,
				}),
				literal(0),
			),
		);
	});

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
