import { executeRyotqlRecipe } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { readAllPages } from "@ryot-io/plugin-kit/ryotql";

import {
	libraryIdsRecipe,
	libraryLinkChanges,
	linkRuns,
	sharedLinksRecipe,
	withOtherLinks,
} from "../../../exercise-library";
import {
	ExerciseLibraryPageInput,
	ExerciseLibraryPageOutput,
} from "../../../exercise-library-contracts";
import { exerciseLinks, loadExercises } from "./shared";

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
			const exercises = yield* idsOf("exercise");
			const groups = exerciseLinks(library, {
				exercises,
				targets: yield* idsOf("exercise-target"),
				equipment: yield* idsOf("exercise-equipment"),
			});
			const { items: sharedLinks } = yield* readAllPages((after) =>
				executeRyotqlRecipe(
					host.executeRyotql,
					sharedLinksRecipe,
					{},
					{ pages: { links: { after } } },
				),
			);
			const libraryExerciseIds = new Set(
				library.flatMap(({ externalId }) => exercises.get(externalId) ?? []),
			);
			const runs = linkRuns(withOtherLinks(groups, sharedLinks, libraryExerciseIds));
			return {
				changes: libraryLinkChanges(runs[page - 1] ?? []),
				output: { nextPage: page < runs.length ? page + 1 : null },
			};
		}),
});
