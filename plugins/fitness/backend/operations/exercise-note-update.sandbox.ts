import { updateEventChange } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EventId, reviewPropertiesPatch } from "@ryot-io/plugin-kit/schema";

import { exerciseNoteUpdateContract } from "../../shared/operation-contracts";
import { requireExerciseNote } from "./exercise-notes";

export default defineOperation({
	name: "Update exercise note",
	contract: exerciseNoteUpdateContract,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Update exercise note",
		hints: { destructive: true, idempotent: false },
		description:
			"Replace the text or rating of an existing private exercise note. Returns the updated count.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			const eventId = yield* requireExerciseNote(input.noteId, host.executeRyotql);
			return {
				output: { count: 1 },
				changes: {
					events: {
						changes: [
							updateEventChange(EventId.make(eventId), {
								properties: reviewPropertiesPatch(input),
							}),
						],
					},
				},
			};
		}),
});
