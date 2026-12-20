import { createEventChange, existingEntity } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EntityId, reviewProperties } from "@ryot-io/plugin-kit/schema";

import { exerciseNoteCreateContract } from "../../shared/operation-contracts";
import { requireExerciseNoteExercise } from "./exercise-notes";

export default defineOperation({
	name: "Create exercise note",
	contract: exerciseNoteCreateContract,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Add exercise note",
		hints: { idempotent: false, destructive: false },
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
