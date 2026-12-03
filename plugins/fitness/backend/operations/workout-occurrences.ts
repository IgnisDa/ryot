import {
	executeRyotqlRecipe,
	readAllPages,
	type ScriptHost,
} from "@ryot-app/plugin-backend-sdk/core";

import { workoutOccurrencesRecipe } from "../../shared/workout-taxonomy-recipes";

export const readWorkoutOccurrences = (host: ScriptHost, workoutId: string) =>
	readAllPages((after) =>
		executeRyotqlRecipe(
			host.executeRyotql,
			workoutOccurrencesRecipe({ reference: { kind: "self" } }),
			{ workoutId },
			{ pages: { occurrences: { after } } },
		),
	);
