import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import {
	WorkoutEditorSaveInputSchema,
	WorkoutEditorSaveOutputSchema,
} from "../../shared/workout-editor-operations";
import { saveWorkoutEditor } from "./workout-editor-save";

export default defineOperation({
	run: saveWorkoutEditor,
	slug: "workout-editor-save",
	name: "Save workout or template",
	input: WorkoutEditorSaveInputSchema,
	output: WorkoutEditorSaveOutputSchema,
	public: {
		auth: "user",
		title: "Save workout",
		demoAccess: "protected",
		hints: { readOnly: false, idempotent: false, destructive: true },
		description:
			"Create or update a workout or template, including exercises and sets. Conflict snapshots reject stale updates; repeated creation calls can create additional workouts.",
	},
});
