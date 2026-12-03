import { defineAutomation, notifySignals } from "@ryot-app/plugin-backend-sdk/automation";
import { Schema } from "@ryot-app/plugin-backend-sdk/effect";

import { catalogMessage } from "../../shared/messages.generated";

export default defineAutomation({
	slug: "fitness.notification",
	name: "Fitness notification",
	retry: { maxAttempts: 1, maxDelayMs: 60000, initialDelayMs: 1000, externalIdempotency: "none" },
	run: notifySignals({
		"workout.created": {
			properties: Schema.Struct({ workoutName: Schema.String }),
			notify: ({ workoutName }) => catalogMessage("notification.workout-created", { workoutName }),
		},
	}),
	trigger: {
		inputProjection: { signal: { properties: ["workoutName"] } },
		targets: [
			{
				operation: "emit" as const,
				resource: "signal" as const,
				signalSchemaSlug: "workout.created",
			},
		],
	},
});
