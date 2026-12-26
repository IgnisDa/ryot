import { Schema } from "@ryot-io/plugin-kit/effect";
import { EntityId } from "@ryot-io/plugin-kit/schema";

export const ExerciseMergeInputSchema = Schema.Struct({ mergeFrom: EntityId, mergeInto: EntityId });

export const ExerciseMergeOutputSchema = Schema.Struct({ mergeInto: EntityId });
