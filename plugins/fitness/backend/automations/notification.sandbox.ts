import { defineAutomation, notifySignals } from "@ryot-app/plugin-backend-sdk/automation";
import { Schema } from "@ryot-app/plugin-backend-sdk/effect";

import { catalogMessage } from "../../shared/messages.generated";

export default defineAutomation({
	name: "Fitness Signal Notification",
	slug: "automation.fitness-notification",
	inputProjection: { signal: { properties: ["workoutName"] } },
	run: notifySignals({
		"workout.created": {
			properties: Schema.Struct({ workoutName: Schema.String }),
			notify: ({ workoutName }) => catalogMessage("notification.workout-created", { workoutName }),
		},
	}),
});
