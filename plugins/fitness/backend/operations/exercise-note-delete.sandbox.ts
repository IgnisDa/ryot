import { deleteEventChange } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EventId } from "@ryot-io/plugin-kit/schema";

import { exerciseNoteDeleteContract } from "../../shared/operation-contracts";
import { requireExerciseNote } from "./exercise-notes";

export default defineOperation({
	name: "Delete exercise note",
	contract: exerciseNoteDeleteContract,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Delete exercise note",
		hints: { destructive: true, idempotent: false },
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
