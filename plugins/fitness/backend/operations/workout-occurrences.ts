import { executeRyotqlRecipe, type ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { readAllPages } from "@ryot-io/plugin-kit/ryotql";

import { workoutOccurrencesRecipe } from "../../shared/workout-taxonomy-recipes";

export const readWorkoutOccurrences = (host: ScriptHost, workoutId: string) =>
	readAllPages((after) =>
		executeRyotqlRecipe(
			host.executeRyotql,
			workoutOccurrencesRecipe({ reference: { kind: "self" } }),
			{ workoutId },
			{ pages: { occurrences: { after } } },
		),
	).pipe(Effect.map(({ items }) => items));
