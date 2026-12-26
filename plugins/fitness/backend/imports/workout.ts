import type { GenericImportWriteItem } from "@ryot-io/plugin-backend-sdk/imports";
import type { JsonValue } from "@ryot-io/plugin-kit/schema";

import { buildWorkoutSetEventProperties } from "../../shared/workout-set";
import { workoutOperationId, workoutRecordId } from "./identity";
import { fitnessImportUnits } from "./units";
import type { WorkoutImportItem } from "./workout-domain";

export const toWorkoutWriteItem = (workout: WorkoutImportItem): GenericImportWriteItem => {
	const operationId = (...parts: Array<string | number>) =>
		workoutOperationId(workout.itemIndex, ...parts);
	const workoutProperties: Record<string, JsonValue> = { startedAt: workout.startedAt };
	if (workout.activeDuration !== undefined) {
		workoutProperties["activeDuration"] = workout.activeDuration;
	}
	if (workout.endedAt) {
		workoutProperties["endedAt"] = workout.endedAt;
	}
	if (workout.comment) {
		workoutProperties["comment"] = workout.comment;
	}

	return {
		itemIndex: workout.itemIndex,
		subjectEntityAlias: "workout",
		sourceLabel: workout.sourceLabel,
		sourceIdentifier: workout.sourceIdentifier,
		recordId: workoutRecordId(workout.itemIndex),
		relationships: workout.exercises.map((_exercise, index) => ({
			properties: {},
			targetAlias: "fitness-library",
			propertiesMode: "merge" as const,
			sourceAlias: `exercise-${index}`,
			relationshipSchemaSlug: "in-fitness-library",
			operationId: operationId("exercise-membership", index),
		})),
		entities: [
			...workout.exercises.map((exercise, index) => ({
				name: exercise.name,
				scope: "user" as const,
				alias: `exercise-${index}`,
				entitySchemaSlug: "exercise",
				operationId: operationId("exercise", index),
				properties: { images: [], instructions: [], kind: exercise.kind },
				match: {
					name: exercise.name,
					nameNormalization: "slug" as const,
					properties: { kind: exercise.kind },
				},
				providerResolution: {
					value: exercise.name,
					identifierType: "name",
					providerSlug: "exercise.free-exercise-db",
				},
			})),
			...(workout.exercises.length > 0
				? [
						{
							properties: {},
							existingOnly: true,
							scope: "user" as const,
							name: "Fitness Library",
							alias: "fitness-library",
							entitySchemaSlug: "fitness-library",
							operationId: operationId("fitness-library"),
							match: { properties: {}, name: "Fitness Library" },
						},
					]
				: []),
			{
				alias: "workout",
				name: workout.name,
				entitySchemaSlug: "workout",
				properties: workoutProperties,
				operationId: operationId("entity"),
				outcome: { recordKind: "workouts", unit: fitnessImportUnits.workouts },
			},
		],
		events: workout.exercises.flatMap((exercise, exerciseOrder) => [
			...(exercise.sets.length === 0
				? []
				: [
						{
							sessionEntityAlias: "workout",
							occurredAt: workout.startedAt,
							eventSchemaSlug: "workout-exercise",
							entityAlias: `exercise-${exerciseOrder}`,
							operationId: operationId("occurrence", exerciseOrder),
							properties: {
								targets: [],
								exerciseOrder,
								equipment: [],
								exerciseKind: exercise.kind,
								occurrenceKey: exerciseOrder,
							},
						},
					]),
			...exercise.sets.map((set, setOrder) => ({
				sessionEntityAlias: "workout",
				eventSchemaSlug: "workout-set",
				entityAlias: `exercise-${exerciseOrder}`,
				occurredAt: set.confirmedAt ?? workout.startedAt,
				operationId: operationId("set", exerciseOrder, setOrder),
				outcome: { recordKind: "workout-sets", unit: fitnessImportUnits["workout-sets"] },
				attribution: {
					sourceLabel: workout.sourceLabel,
					sourceIdentifier: workout.sourceIdentifier,
					recordId: workoutRecordId(workout.itemIndex),
				},
				properties: buildWorkoutSetEventProperties({
					...set,
					setOrder,
					setLot: set.setLot,
					exerciseKind: exercise.kind,
					occurrenceKey: exerciseOrder,
				}),
			})),
		]),
	};
};
