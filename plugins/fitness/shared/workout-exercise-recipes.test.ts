import { expect, it } from "bun:test";

import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import { workoutExercisePickerRecipe } from "./workout-exercise-recipes";

it("filters the paged exercise picker by selected categories and includes taxonomy labels", () => {
	const recipe = bindRecipe(workoutExercisePickerRecipe({ reference: { kind: "self" } }), {
		sort: "name",
		ownOnly: true,
		search: "bench",
		forces: ["pull", "push"],
		after: "exercise-cursor",
		levels: ["beginner", "expert"],
		targetIds: ["target-1", "target-2"],
		mechanics: ["compound", "isolation"],
		kinds: ["reps_and_weight", "duration"],
		equipmentIds: ["equipment-1", "equipment-2"],
		collectionIds: ["collection-1", "collection-2"],
	});
	const query = recipe.document.queries.exercises;
	if (query?.output.type !== "rows") {
		throw new Error("Expected picker exercise rows");
	}
	expect(query.output.pagination).toEqual({ limit: 100, after: "exercise-cursor" });
	const where = JSON.stringify(query.where);
	expect(where).toContain('"value":"bench"');
	expect(where).toContain('"value":"reps_and_weight"');
	expect(where).toContain('"value":"pull"');
	expect(where).toContain('"value":"beginner"');
	expect(where).toContain('"value":"compound"');
	expect(where).toContain('"field":"relationshipSchemaPluginId"');
	expect(where).toContain('"field":"entitySchemaPluginId"');
	expect(where).toContain('"reference":{"kind":"self"}');
	expect(where).toContain('"value":"in-fitness-library"');
	expect(where).toContain('"value":"exercise-targets"');
	expect(where).toContain('"alias":"sharedTaxonomyRelationship"');
	expect(where).toContain('"value":"target-1"');
	expect(where).toContain('"value":"exercise-uses-equipment"');
	expect(where).toContain('"value":"equipment-1"');
	expect(where).toContain('"value":"member-of"');
	expect(where).toContain('"type":"in"');
	expect(where).toContain('"type":"isNull"');
	const include = JSON.stringify(query.output.include);
	expect(include).toContain('"key":"targets"');
	expect(include).toContain('"key":"equipment"');
	const libraryMembership =
		query.where?.type === "and"
			? query.where.predicates.find(
					(predicate) =>
						predicate.type === "exists" && predicate.query.from.alias === "pickerLibrary",
				)
			: undefined;
	expect(libraryMembership).toBeDefined();
});

it("orders the picker by performed set count, then own exercises, then name by default", () => {
	const recipe = bindRecipe(workoutExercisePickerRecipe({ reference: { kind: "self" } }), {});
	const query = recipe.document.queries.exercises;
	if (query?.output.type !== "rows") {
		throw new Error("Expected picker exercise rows");
	}
	expect(query.output.orderBy).toHaveLength(4);
	expect(query.output.orderBy[0]).toMatchObject({ direction: "desc", expr: { type: "aggregate" } });
	expect(JSON.stringify(query.output.orderBy[0])).toContain('"function":"count"');
	expect(JSON.stringify(query.output.orderBy[0])).toContain('"value":"workout-set"');
	expect(JSON.stringify(query.output.orderBy[1])).toContain('"value":"in-fitness-library"');
	expect(query.output.orderBy[2]).toEqual({
		direction: "asc",
		expr: { field: "name", type: "column", tableAlias: "pickerExercise" },
	});
});
