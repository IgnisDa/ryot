import { defineAutomation } from "@ryot-app/plugin-backend-sdk/automation";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";

export default defineAutomation({
	name: "Workout Created Detector",
	slug: "automation.workout-created",
	inputProjection: { event: { compareProperties: [], properties: ["workoutName"] } },
	run: ({ automation }) => {
		const payload = automation.payload;
		if (
			payload.resource !== "event" ||
			payload.operation !== "create" ||
			payload.after.entitySchemaSlug !== "workout" ||
			payload.after.eventSchemaSlug !== "workout-completed"
		) {
			return Effect.succeed({});
		}
		const workoutId = payload.after.entityId;
		const workoutName = payload.after.properties["workoutName"];
		if (typeof workoutName !== "string" || workoutName.length === 0) {
			return Effect.succeed({});
		}
		return Effect.succeed({
			changes: {
				signals: [
					{
						discriminator: workoutId,
						schemaSlug: "workout.created",
						properties: { workoutId, workoutName },
					},
				],
			},
		});
	},
});
