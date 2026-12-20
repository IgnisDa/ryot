import { describe, expect, it } from "bun:test";

import type { RyotQLDocument as ImportedRyotQLDocument } from "@ryot-io/contract/modules/ryotql/language";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import type { Recipe } from "@ryot-io/plugin-kit/ryotql";
import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import { mangaRecipes } from "./manga-recipes";

const ACTIVITY_RECIPE = bindRecipe(mangaRecipes.activityRecipe({ reference: { kind: "self" } }), {
	entityId: "manga-1",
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

describe("media manga query recipes", () => {
	it("carries the recorded position on every activity event", () => {
		expect(fieldExpr(ACTIVITY_RECIPE, "events", "position")).toMatchObject({
			type: "cast",
			target: "json",
			expr: { type: "jsonPath", path: ["position"] },
		});
	});
});
