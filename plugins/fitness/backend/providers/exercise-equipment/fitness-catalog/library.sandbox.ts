import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { exerciseEquipmentCatalog } from "../../../../shared/taxonomy";
import { libraryEntities } from "../../../exercise-library";
import { ExerciseLibraryTaxonomyOutput } from "../../../exercise-library-contracts";

export default defineOperation({
	input: Schema.Struct({}),
	name: "Add every known equipment",
	output: ExerciseLibraryTaxonomyOutput,
	slug: "exercise-equipment.fitness-catalog.library",
	run: () =>
		libraryEntities("exercise-equipment", exerciseEquipmentCatalog).pipe(
			Effect.map((changes) => ({ changes, output: { count: exerciseEquipmentCatalog.length } })),
		),
});
