import { Schema } from "@ryot-app/plugin-kit/effect";
import { EntityId, SubmissionEnvelope } from "@ryot-app/plugin-kit/schema";

export const workoutDeleteOperationSlug = "workout-delete";
export const workoutTemplateDeleteOperationSlug = "workout-template-delete";

export const WorkoutDeleteInputSchema = Schema.Struct({
	...SubmissionEnvelope.fields,
	entityId: EntityId,
});

export const WorkoutDeleteOutputSchema = Schema.Struct({ entityId: EntityId });
