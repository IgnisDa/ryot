import { describe, expect, it } from "bun:test";

import type { RyotQLDocument as ImportedRyotQLDocument } from "@ryot-io/contract/modules/ryotql/language";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { column, inArray, isNull, literal, type Recipe, table } from "@ryot-io/plugin-kit/ryotql";
import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";
import { arrayContaining } from "@ryot-io/testing/matchers";

import { movieRecipes } from "./movie-recipes";

const SUMMARY_RECIPE = bindRecipe(movieRecipes.summaryRecipe({ reference: { kind: "self" } }), {
	entityId: "movie-1",
});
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

describe("media movie query recipes", () => {
	it("derives flat lifecycle state without any session-scoped predicate", () => {
		expect(JSON.stringify(fieldExpr(SUMMARY_RECIPE, "summary", "state"))).not.toContain(
			"sessionEntityId",
		);
		expect(JSON.stringify(fieldExpr(SUMMARY_RECIPE, "summary", "progressPercent"))).not.toContain(
			"sessionEntityId",
		);
	});

	it("reports progress only after the entity's own latest completion or list-state boundary", () => {
		const progress = fieldExpr(SUMMARY_RECIPE, "summary", "progressPercent");
		if (progress.type !== "first") {
			throw new Error("Expected the latest progress event's percent");
		}
		const boundary = table("event", "movieSummaryLifecycleProgressBoundary");
		const [boundaryJoin] = progress.query.joins ?? [];
		expect(boundaryJoin).toMatchObject({
			type: "left",
			table: boundary,
			on: {
				predicates: arrayContaining([
					inArray(column(boundary, "eventSchemaSlug"), [
						literal("complete"),
						literal("list-state"),
					]),
				]),
			},
		});
		expect(progress.query.where).toMatchObject({
			predicates: arrayContaining([isNull(column(boundary, "id"))]),
		});
	});
});
