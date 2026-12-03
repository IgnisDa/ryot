import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { getExerciseDetails, resolveExercise, searchExercises } from "./shared";

export default defineProvider({
	entitySchema: "exercise",
	slug: "exercise.free-exercise-db",
	information: { source: "free-exercise-db" },
	name: catalogMessage("provider.exercise-free-exercise-db.name"),
	operations: {
		search: (input, host, execution) => searchExercises(input, host, execution),
		resolve: (input, host, execution) => resolveExercise(input, host, execution),
		details: (input, host, execution) => getExerciseDetails(input, host, execution),
	},
});
