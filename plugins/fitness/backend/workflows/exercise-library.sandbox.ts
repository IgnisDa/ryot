import {
	defineOperationReference,
	defineWorkflow,
	Effect,
} from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";

import {
	ExerciseLibraryPageInput,
	ExerciseLibraryPageOutput,
	ExerciseLibraryTaxonomyOutput,
} from "../exercise-library-contracts";

const taxonomyReference = <const Slug extends string>(operationSlug: Slug) =>
	defineOperationReference({
		operationSlug,
		input: Schema.Struct({}),
		output: ExerciseLibraryTaxonomyOutput,
	});

const pageReference = <const Slug extends string>(operationSlug: Slug) =>
	defineOperationReference({
		operationSlug,
		input: ExerciseLibraryPageInput,
		output: ExerciseLibraryPageOutput,
	});

const targets = taxonomyReference("exercise-target.fitness-catalog.library");
const equipment = taxonomyReference("exercise-equipment.fitness-catalog.library");
const exercises = pageReference("exercise.free-exercise-db.library");
const links = pageReference("exercise.free-exercise-db.library-links");

export default defineWorkflow({
	slug: "exercise-library",
	input: Schema.Struct({}),
	name: "Exercise library refresh",
	output: Schema.Struct({ pages: Schema.Int }),
	run: (_input, step) =>
		Effect.gen(function* () {
			yield* step.activity("targets", targets, {});
			yield* step.activity("equipment", equipment, {});
			let pages = 0;
			for (const [name, reference] of [
				["exercises", exercises],
				["links", links],
			] as const) {
				let page: null | number = 1;
				while (page !== null) {
					const result: typeof ExerciseLibraryPageOutput.Type = yield* step.activity(
						`${name}-${page}`,
						reference,
						{ page },
					);
					pages += 1;
					page = result.nextPage;
				}
			}
			return { output: { pages } };
		}),
});
