import type { LocalMessage } from "@ryot-io/plugin-kit/messages";

import type {
	ExerciseForce,
	ExerciseKind,
	ExerciseLevel,
	ExerciseMechanic,
} from "./exercise-kinds";
import { catalogMessage } from "./messages.generated";
import type { exerciseTargetKinds, exerciseTargetRoles } from "./taxonomy";

export const exerciseKindLabels = {
	reps: catalogMessage("browse.exercise-kind.reps"),
	duration: catalogMessage("browse.exercise-kind.duration"),
	reps_and_weight: catalogMessage("browse.exercise-kind.reps-and-weight"),
	reps_and_duration: catalogMessage("browse.exercise-kind.reps-and-duration"),
	distance_and_duration: catalogMessage("browse.exercise-kind.distance-and-duration"),
	reps_and_duration_and_distance: catalogMessage(
		"browse.exercise-kind.reps-and-duration-and-distance",
	),
} satisfies Record<ExerciseKind, LocalMessage>;

export const exerciseForceLabels = {
	pull: catalogMessage("browse.exercise-force.pull"),
	push: catalogMessage("browse.exercise-force.push"),
	static: catalogMessage("browse.exercise-force.static"),
} satisfies Record<ExerciseForce, LocalMessage>;

export const exerciseLevelLabels = {
	expert: catalogMessage("browse.exercise-level.expert"),
	beginner: catalogMessage("browse.exercise-level.beginner"),
	intermediate: catalogMessage("browse.exercise-level.intermediate"),
} satisfies Record<ExerciseLevel, LocalMessage>;

export const exerciseMechanicLabels = {
	compound: catalogMessage("browse.exercise-mechanic.compound"),
	isolation: catalogMessage("browse.exercise-mechanic.isolation"),
} satisfies Record<ExerciseMechanic, LocalMessage>;

export const exerciseTargetKindLabels = {
	joint: catalogMessage("choice.exercise-target.joint"),
	fascia: catalogMessage("choice.exercise-target.fascia"),
	muscle: catalogMessage("choice.exercise-target.muscle"),
	region: catalogMessage("choice.exercise-target.region"),
	tendon: catalogMessage("choice.exercise-target.tendon"),
	muscle_region: catalogMessage("choice.exercise-target.muscle-group"),
} satisfies Record<(typeof exerciseTargetKinds)[number], LocalMessage>;

export const exerciseTargetRoleLabels = {
	primary: catalogMessage("choice.exercise-role.primary"),
	secondary: catalogMessage("choice.exercise-role.secondary"),
	stabilizer: catalogMessage("choice.exercise-role.stabilizer"),
} satisfies Record<(typeof exerciseTargetRoles)[number], LocalMessage>;
