import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { exerciseTargetCatalog } from "../../../../shared/taxonomy";
import { libraryEntities } from "../../../exercise-library";
import { ExerciseLibraryTaxonomyOutput } from "../../../exercise-library-contracts";

export default defineOperation({
	input: Schema.Struct({}),
	name: "Add every known muscles",
	output: ExerciseLibraryTaxonomyOutput,
	slug: "exercise-target.fitness-catalog.library",
	run: () =>
		libraryEntities("exercise-target", exerciseTargetCatalog).pipe(
			Effect.map((changes) => ({ changes, output: { count: exerciseTargetCatalog.length } })),
		),
});
