import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import {
	WorkoutEditorContextInputSchema,
	WorkoutEditorContextOutputSchema,
} from "../../shared/workout-editor-context-operations";
import { WorkoutPreferenceSettingsSchema } from "../../shared/workout-editor-preferences";

export default defineOperation({
	slug: "workout-editor-context",
	name: "Load workout editor context",
	input: WorkoutEditorContextInputSchema,
	output: WorkoutEditorContextOutputSchema,
	run: (_, host) =>
		Effect.gen(function* () {
			const settings = yield* Schema.decodeUnknownEffect(WorkoutPreferenceSettingsSchema)(
				yield* host.getUserSettings(),
			);
			return { settings };
		}).pipe(Effect.map((output) => ({ output }))),
	public: {
		auth: "user",
		demoAccess: "allowed",
		title: "Load workout editor",
		hints: { readOnly: true, idempotent: true, destructive: false },
		description:
			"Read workout editor preferences and Pro availability for the current user without changing settings or workout data.",
	},
});
