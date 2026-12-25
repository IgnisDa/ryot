import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { libraryEntities } from "../../../exercise-library";
import {
	ExerciseLibraryPageInput,
	ExerciseLibraryPageOutput,
} from "../../../exercise-library-contracts";
import { loadExercises } from "./shared";

const PAGE_SIZE = 150;

export default defineOperation({
	input: ExerciseLibraryPageInput,
	output: ExerciseLibraryPageOutput,
	slug: "exercise.free-exercise-db.library",
	name: "Add a page of the exercise library",
	run: ({ page }, host, execution) =>
		Effect.gen(function* () {
			const exercises = yield* loadExercises(host, execution);
			const end = page * PAGE_SIZE;
			return {
				output: { nextPage: end < exercises.length ? page + 1 : null },
				changes: yield* libraryEntities("exercise", exercises.slice(end - PAGE_SIZE, end)),
			};
		}),
});
