import { executeRyotqlRecipe } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { libraryIdsRecipe, libraryLinkChanges } from "../../../exercise-library";
import {
	ExerciseLibraryPageInput,
	ExerciseLibraryPageOutput,
} from "../../../exercise-library-contracts";
import { exerciseLinks, loadExercises } from "./shared";

const PAGE_SIZE = 25;

export default defineOperation({
	input: ExerciseLibraryPageInput,
	output: ExerciseLibraryPageOutput,
	slug: "exercise.free-exercise-db.library-links",
	name: "Link the exercise library to its muscles and equipment",
	run: ({ page }, host, execution) =>
		Effect.gen(function* () {
			const library = yield* loadExercises(host, execution);
			const end = page * PAGE_SIZE;
			const exercises = library.slice(end - PAGE_SIZE, end);
			const idsOf = (entitySchemaSlug: string, externalIds: readonly string[]) =>
				executeRyotqlRecipe(host.executeRyotql, libraryIdsRecipe, {
					entitySchemaSlug,
					externalIds: [...new Set(externalIds)],
				}).pipe(
					Effect.map(({ items }) => new Map(items.map((item) => [item.externalId, item.id]))),
				);
			const groups = exerciseLinks(exercises, {
				exercises: yield* idsOf(
					"exercise",
					exercises.map(({ externalId }) => externalId),
				),
				equipment: yield* idsOf(
					"exercise-equipment",
					exercises.flatMap(({ equipment }) => equipment ?? []),
				),
				targets: yield* idsOf(
					"exercise-target",
					exercises.flatMap(({ primaryMuscles, secondaryMuscles }) =>
						primaryMuscles.concat(secondaryMuscles),
					),
				),
			});
			return {
				changes: libraryLinkChanges(groups),
				output: { nextPage: end < library.length ? page + 1 : null },
			};
		}),
});
