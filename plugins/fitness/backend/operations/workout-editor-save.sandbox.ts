import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";

import { workoutEditorSaveContract } from "../../shared/operation-contracts";
import { saveWorkoutEditor } from "./workout-editor-save";

export default defineOperation({
	run: saveWorkoutEditor,
	name: "Save workout or template",
	contract: workoutEditorSaveContract,
	public: {
		auth: "user",
		title: "Save workout",
		demoAccess: "protected",
		hints: { idempotent: false, destructive: true },
		description:
			"Create or update a workout or template, including exercises and sets. Conflict snapshots reject stale updates; repeated creation calls can create additional workouts.",
	},
});
