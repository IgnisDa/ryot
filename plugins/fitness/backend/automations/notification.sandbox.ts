import { defineAutomation, signalNotification } from "@ryot-app/plugin-backend-sdk/automation";
import { Schema } from "@ryot-app/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";

const notification = signalNotification({
	"workout.created": {
		properties: Schema.Struct({ workoutName: Schema.String }),
		notify: ({ workoutName }) => catalogMessage("notification.workout-created", { workoutName }),
	},
});

export default defineAutomation({
	run: notification.run,
	slug: "fitness.notification",
	name: "Fitness notification",
	retry: { maxAttempts: 1, maxDelayMs: 60000, initialDelayMs: 1000, externalIdempotency: "none" },
	trigger: {
		targets: notification.targets,
		inputProjection: { signal: { properties: ["workoutName"] } },
	},
});
