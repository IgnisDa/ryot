import { deleteEventChange } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { EventId } from "@ryot-app/plugin-kit/schema";

import { ExerciseNoteDeleteInput, ExerciseNoteOutput } from "../../shared/exercise-note-operations";
import { requireExerciseNote } from "./exercise-notes";

export default defineOperation({
	output: ExerciseNoteOutput,
	name: "Delete exercise note",
	slug: "exercise-note-delete",
	input: ExerciseNoteDeleteInput,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Delete exercise note",
		hints: { readOnly: false, destructive: true, idempotent: false },
		description:
			"Permanently delete an existing private exercise note and return the deleted count.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			const eventId = yield* requireExerciseNote(input.noteId, host.executeRyotql);
			return {
				output: { count: 1 },
				changes: { events: { changes: [deleteEventChange(EventId.make(eventId))] } },
			};
		}),
});
