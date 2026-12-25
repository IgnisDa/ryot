import { Schema } from "@ryot-io/plugin-kit/effect";
import type { IsoTimestamp } from "@ryot-io/plugin-kit/schema";
import { LocalAssetLocator, RemoteAssetLocator, S3AssetLocator } from "@ryot-io/plugin-kit/schema";

import type { ExerciseKind } from "./exercise-kinds";
import type { WorkoutSetMeasurementsSchema } from "./workout-records";

export const workoutSetLots = ["normal", "warm_up", "drop", "failure"] as const;

export const WorkoutSetLotSchema = Schema.Literals(workoutSetLots);
export type WorkoutSetLot = typeof WorkoutSetLotSchema.Type;

export const requiredWorkoutMeasurementsByKind: Record<
	ExerciseKind,
	ReadonlyArray<keyof typeof WorkoutSetMeasurementsSchema.Type>
> = {
	reps: ["reps"],
	duration: ["duration"],
	reps_and_weight: ["weight", "reps"],
	reps_and_duration: ["reps", "duration"],
	distance_and_duration: ["distance", "duration"],
	reps_and_duration_and_distance: ["reps", "duration", "distance"],
};

const WorkoutSetAssetLocatorSchema = Schema.Union([
	LocalAssetLocator,
	RemoteAssetLocator,
	S3AssetLocator,
]);
export const WorkoutEditorMediaSchema = Schema.Array(WorkoutSetAssetLocatorSchema);
export type WorkoutSetAssetLocator = typeof WorkoutSetAssetLocatorSchema.Type;

type WorkoutSetPropertiesInput = typeof WorkoutSetMeasurementsSchema.Type & {
	readonly setOrder: number;
	readonly occurrenceKey: number;
	readonly setLot: WorkoutSetLot;
	readonly rpe?: number | undefined;
	readonly note?: string | undefined;
	readonly exerciseKind: ExerciseKind;
	readonly restTime?: number | undefined;
	readonly confirmedAt?: undefined | typeof IsoTimestamp.Type;
	readonly restTimerStartedAt?: undefined | typeof IsoTimestamp.Type;
};

export const workoutSetEditableFields = [
	"confirmedAt",
	"distance",
	"duration",
	"exerciseKind",
	"occurrenceKey",
	"note",
	"reps",
	"restTime",
	"restTimerStartedAt",
	"rpe",
	"setLot",
	"setOrder",
	"weight",
] as const satisfies ReadonlyArray<keyof WorkoutSetPropertiesInput>;
export const workoutSetDerivedFields = ["oneRm", "pace", "personalBests", "volume"] as const;
export type WorkoutSetField =
	(typeof workoutSetDerivedFields)[number] | (typeof workoutSetEditableFields)[number];

export const selectWorkoutSetMeasurements = (
	kind: ExerciseKind,
	measurements: typeof WorkoutSetMeasurementsSchema.Type,
): { readonly [Field in keyof typeof WorkoutSetMeasurementsSchema.Type]?: number } => {
	return Object.fromEntries(
		requiredWorkoutMeasurementsByKind[kind].flatMap((field) =>
			measurements[field] === undefined ? [] : [[field, measurements[field]]],
		),
	);
};

export const buildWorkoutSetEventProperties = (input: WorkoutSetPropertiesInput) => ({
	setLot: input.setLot,
	setOrder: input.setOrder,
	exerciseKind: input.exerciseKind,
	occurrenceKey: input.occurrenceKey,
	...(input.note === undefined ? {} : { note: input.note }),
	...(input.confirmedAt === undefined ? {} : { confirmedAt: input.confirmedAt }),
	...(input.restTime === undefined ? {} : { restTime: input.restTime }),
	...(input.restTimerStartedAt === undefined
		? {}
		: { restTimerStartedAt: input.restTimerStartedAt }),
	...(input.rpe === undefined ? {} : { rpe: input.rpe }),
	...selectWorkoutSetMeasurements(input.exerciseKind, input),
});

export const hasTemplateSetContent = (set: {
	readonly hasRpe: boolean;
	readonly hasRest: boolean;
	readonly hasMeasurement: boolean;
	readonly note: string | undefined;
}) => set.hasMeasurement || set.hasRest || set.hasRpe || (set.note?.trim().length ?? 0) > 0;
