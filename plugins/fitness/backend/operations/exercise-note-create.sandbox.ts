import { createEventChange, existingEntity } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { EntityId, reviewProperties } from "@ryot-app/plugin-kit/schema";

import { ExerciseNoteCreateInput, ExerciseNoteOutput } from "../../shared/exercise-note-operations";
import { requireExerciseNoteExercise } from "./exercise-notes";

export default defineOperation({
	output: ExerciseNoteOutput,
	name: "Create exercise note",
	slug: "exercise-note-create",
	input: ExerciseNoteCreateInput,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Add exercise note",
		hints: { readOnly: false, idempotent: false, destructive: false },
		description:
			"Create a private text note with an optional rating attached to an exercise and return the saved count.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			const exerciseId = yield* requireExerciseNoteExercise(input.exerciseId, host.executeRyotql);
			return {
				output: { count: 1 },
				changes: {
					events: {
						changes: [
							createEventChange(`review:${exerciseId}`, {
								eventSchemaSlug: "review",
								entity: existingEntity(EntityId.make(exerciseId)),
								properties: reviewProperties({ text: input.text, rating: input.rating ?? null }),
							}),
						],
					},
				},
			};
		}),
});
