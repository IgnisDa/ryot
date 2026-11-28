import { readAllPages, type ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { executeRyotqlRecipe } from "@ryot-app/plugin-backend-sdk/ryotql";

import { workoutOccurrencesRecipe } from "../../shared/workout-taxonomy-recipes";

/** Every exercise occurrence a workout records. */
export const readWorkoutOccurrences = (host: ScriptHost, workoutId: string) =>
	readAllPages((after) =>
		executeRyotqlRecipe(
			host.executeRyotql,
			workoutOccurrencesRecipe({ reference: { kind: "self" } }),
			{ workoutId },
			{ pages: { occurrences: { after } } },
		),
	);
