import { Schema } from "@ryot-io/plugin-kit/effect";
import { EntityId } from "@ryot-io/plugin-kit/schema";

import { exerciseKindSchema } from "./exercise-kinds";
import { NonNegativeInt } from "./fitness-primitives";
import { exerciseTargetRoleSchema } from "./taxonomy";

export const WorkoutExercisePropertiesSchema = Schema.Struct({
	exerciseOrder: NonNegativeInt,
	occurrenceKey: NonNegativeInt,
	exerciseKind: exerciseKindSchema,
	equipment: Schema.Array(EntityId),
	targets: Schema.Array(
		Schema.Struct({ entityId: EntityId, role: Schema.NullOr(exerciseTargetRoleSchema) }),
	),
});
