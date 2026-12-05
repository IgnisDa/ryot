import { Schema } from "@ryot-app/plugin-kit/effect";
import { EntityId, IsoTimestamp, SubmissionEnvelope } from "@ryot-app/plugin-kit/schema";

import { WorkoutActiveDurationChangeSchema } from "./workout-editor-operations";

export const WorkoutTimeCorrectionInputSchema = Schema.Struct({
	...SubmissionEnvelope.fields,
	entityId: EntityId,
	startedAt: IsoTimestamp,
	conflictToken: Schema.String,
	endedAt: Schema.optional(IsoTimestamp),
	activeDuration: WorkoutActiveDurationChangeSchema,
});
export const WorkoutTimeCorrectionOutputSchema = Schema.Struct({ entityId: EntityId });
