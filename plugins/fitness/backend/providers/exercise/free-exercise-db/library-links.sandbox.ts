import { executeRyotqlRecipe } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { readAllPages } from "@ryot-io/plugin-kit/ryotql";

import { libraryIdsRecipe, libraryLinkChanges } from "../../../exercise-library";
import {
	ExerciseLibraryPageInput,
	ExerciseLibraryPageOutput,
} from "../../../exercise-library-contracts";
import { exerciseLinks, loadExercises } from "./shared";

const PAGE_SIZE = 50;

export default defineOperation({
	input: ExerciseLibraryPageInput,
	output: ExerciseLibraryPageOutput,
	slug: "exercise.free-exercise-db.library-links",
	name: "Link the exercise library to its muscles and equipment",
	run: ({ page }, host, execution) =>
		Effect.gen(function* () {
			const idsOf = (entitySchemaSlug: string) =>
				readAllPages((after) =>
					executeRyotqlRecipe(
						host.executeRyotql,
						libraryIdsRecipe,
						{ entitySchemaSlug },
						{ pages: { entries: { after } } },
					),
				).pipe(Effect.map(({ items }) => new Map(items.map((item) => [item.externalId, item.id]))));
			const library = yield* loadExercises(host, execution);
			const groups = exerciseLinks(library, {
				exercises: yield* idsOf("exercise"),
				targets: yield* idsOf("exercise-target"),
				equipment: yield* idsOf("exercise-equipment"),
			});
			const end = page * PAGE_SIZE;
			return {
				output: { nextPage: end < groups.length ? page + 1 : null },
				changes: libraryLinkChanges(groups.slice(end - PAGE_SIZE, end)),
			};
		}),
});
