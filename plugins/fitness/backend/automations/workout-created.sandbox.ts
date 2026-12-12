import { defineAutomation } from "@ryot-io/plugin-backend-sdk/automation";
import { Effect } from "@ryot-io/plugin-kit/effect";

export default defineAutomation({
	name: "Workout created",
	slug: "fitness.workout-created",
	trigger: {
		causationSources: ["api"],
		inputProjection: { event: { compareProperties: [], properties: ["workoutName"] } },
		targets: [
			{
				resource: "event" as const,
				entitySchemaSlug: "workout",
				operation: "create" as const,
				owner: { kind: "self" as const },
				eventSchemaSlug: "workout-completed",
			},
		],
	},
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
