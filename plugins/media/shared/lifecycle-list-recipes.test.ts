import { describe, expect, it } from "bun:test";

import { Result } from "@ryot-io/plugin-kit/effect";
import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";
import { savedViewDataSourceAccess, validateRyotQLDocument } from "@ryot-io/ryotql/validator";

import { flatByLifecycleStateRecipe, libraryMediaCountRecipe } from "./lifecycle-list-recipes";

describe("flat lifecycle list recipe", () => {
	it("reads the latest position from events that carry one", () => {
		const recipe = bindRecipe(flatByLifecycleStateRecipe({ reference: { kind: "self" } }), {
			limit: 1,
			states: ["in_progress"],
		});
		const field = (key: string) => {
			const output = recipe.document.queries["items"]?.output;
			if (output?.type !== "rows") {
				throw new Error("Expected rows");
			}
			return JSON.stringify(output.fields.find((entry) => "key" in entry && entry.key === key));
		};

		expect(field("position")).toContain('"type":"isNotNull"');
		expect(field("position")).toContain('"path":["position","position"]');
	});

	it("derives the in-progress percent from the cumulative position over the total", () => {
		const recipe = bindRecipe(flatByLifecycleStateRecipe({ reference: { kind: "self" } }), {
			limit: 1,
			states: ["in_progress"],
		});
		const output = recipe.document.queries["items"]?.output;
		if (output?.type !== "rows") {
			throw new Error("Expected rows");
		}
		const percent = JSON.stringify(
			output.fields.find((entry) => "key" in entry && entry.key === "progressPercent"),
		);

		expect(percent).toContain('"operator":"divide"');
		expect(percent).toContain('"path":["position","position"]');
		expect(percent).toContain('"episodes"');
		expect(percent).toContain('"chapters"');
		expect(percent).toContain('"progressPercent"');
	});
});

describe("library media count recipe", () => {
	it("validates the count document and decodes the count", () => {
		const recipe = bindRecipe(libraryMediaCountRecipe({ kind: "self" }), {});
		expect(validateRyotQLDocument(recipe.document, savedViewDataSourceAccess).error).toBeNull();
		expect(
			Result.getOrThrow(
				recipe.decode({ data: { library: { type: "aggregate", items: [{ count: 3 }] } } }),
			),
		).toBe(3);
	});
});
