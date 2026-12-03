import { updateEventChange } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { EventId, reviewPropertiesPatch } from "@ryot-app/plugin-kit/schema";

import { ExerciseNoteOutput, ExerciseNoteUpdateInput } from "../../shared/exercise-note-operations";
import { requireExerciseNote } from "./exercise-notes";

export default defineOperation({
	output: ExerciseNoteOutput,
	name: "Update exercise note",
	slug: "exercise-note-update",
	input: ExerciseNoteUpdateInput,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Update exercise note",
		hints: { readOnly: false, destructive: true, idempotent: false },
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
