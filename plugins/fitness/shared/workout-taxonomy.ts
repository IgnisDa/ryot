import { Schema } from "@ryot-app/plugin-kit/effect";
import { EntityId } from "@ryot-app/plugin-kit/schema";

import { exerciseKindSchema } from "./exercise-kinds";
import { NonNegativeInt } from "./fitness-primitives";
import { exerciseTargetRoleSchema } from "./taxonomy";

export const WorkoutExercisePropertiesSchema = Schema.Struct({
	exerciseOrder: NonNegativeInt,
	exerciseKind: exerciseKindSchema,
	equipment: Schema.Array(EntityId),
	targets: Schema.Array(
		Schema.Struct({ entityId: EntityId, role: Schema.NullOr(exerciseTargetRoleSchema) }),
	),
});
