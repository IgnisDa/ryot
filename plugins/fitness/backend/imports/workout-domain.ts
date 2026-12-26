import type { LocalMessage } from "@ryot-io/plugin-kit/messages";

import type { ExerciseKind } from "../../shared/exercise-kinds";
import { catalogMessage } from "../../shared/messages.generated";
import type { WorkoutSetLot } from "../../shared/workout-set";

export type WorkoutAdapterResult = {
	failures: WorkoutAdapterFailure[];
	readonly item?: undefined | WorkoutImportItem;
};
export type WorkoutAdapterFailure = {
	readonly detail: LocalMessage;
	readonly recordKind: "workouts" | "exercises";
} & Readonly<Pick<WorkoutImportItem, "itemIndex" | "sourceLabel" | "sourceIdentifier">>;
export type WorkoutImportItem = {
	name: string;
	itemIndex: number;
	startedAt: string;
	sourceLabel: string;
	endedAt: null | string;
	sourceIdentifier: string;
	exercises: WorkoutImportExercise[];
	comment?: null | string | undefined;
	activeDuration?: number | undefined;
};
export type WorkoutImportSet = {
	setLot: WorkoutSetLot;
	note?: string | undefined;
	reps?: number | undefined;
	weight?: number | undefined;
	duration?: number | undefined;
	distance?: number | undefined;
	restTime?: number | undefined;
	confirmedAt?: string | undefined;
	restTimerStartedAt?: string | undefined;
};
type WorkoutImportExercise = { name: string; kind: ExerciseKind; sets: WorkoutImportSet[] };

const hasMeaningfulValue = (value: number | undefined) =>
	value !== undefined && Number.isFinite(value) && value > 0;

const determineWorkoutExerciseKind = (
	sets: Array<Pick<WorkoutImportSet, "reps" | "weight" | "distance" | "duration">>,
): null | ExerciseKind => {
	if (sets.length === 0) {
		return null;
	}

	const hasDistanceAndDuration = sets.some(
		(set) => hasMeaningfulValue(set.distance) && hasMeaningfulValue(set.duration),
	);
	const hasRepsAndDuration = sets.some(
		(set) => hasMeaningfulValue(set.reps) && hasMeaningfulValue(set.duration),
	);
	const hasRepsDurationAndDistance = sets.some(
		(set) =>
			hasMeaningfulValue(set.reps) &&
			hasMeaningfulValue(set.duration) &&
			hasMeaningfulValue(set.distance),
	);
	const hasDurationOnly = sets.some((set) => hasMeaningfulValue(set.duration));
	const hasRepsAndWeight = sets.some(
		(set) =>
			hasMeaningfulValue(set.reps) &&
			set.weight !== undefined &&
			Number.isFinite(set.weight) &&
			set.weight >= 0,
	);
	const hasRepsOnly = sets.some((set) => hasMeaningfulValue(set.reps));

	if (hasRepsDurationAndDistance) {
		return "reps_and_duration_and_distance";
	}
	if (hasRepsAndDuration) {
		return "reps_and_duration";
	}
	if (hasDistanceAndDuration) {
		return "distance_and_duration";
	}
	if (hasDurationOnly) {
		return "duration";
	}
	if (hasRepsAndWeight) {
		return "reps_and_weight";
	}
	if (hasRepsOnly) {
		return "reps";
	}
	return null;
};

export const buildWorkoutItem = <Row extends { readonly itemIndex: number }>(input: {
	readonly rows: readonly Row[];
	readonly failures: WorkoutAdapterFailure[];
	readonly exerciseName: (row: Row) => string;
	readonly toSet: (row: Row) => WorkoutImportSet;
	readonly item: Omit<WorkoutImportItem, "exercises">;
}): WorkoutAdapterResult => {
	const { item, failures } = input;
	const rowsByExercise = new Map<string, Row[]>();
	for (const row of input.rows) {
		const name = input.exerciseName(row);
		rowsByExercise.set(name, [...(rowsByExercise.get(name) ?? []), row]);
	}
	const exercises: WorkoutImportExercise[] = [];
	for (const [name, rows] of rowsByExercise) {
		const sets = rows.map(input.toSet);
		const kind = determineWorkoutExerciseKind(sets);
		if (!kind) {
			failures.push({
				recordKind: "exercises",
				sourceLabel: `Exercise: ${name}`,
				itemIndex: rows[0]?.itemIndex ?? item.itemIndex,
				sourceIdentifier: `${item.sourceIdentifier}:${name}`,
				detail: catalogMessage("import-failure.exercise-kind"),
			});
			continue;
		}
		exercises.push({ kind, sets, name });
	}
	if (exercises.length === 0) {
		failures.push({
			recordKind: "workouts",
			itemIndex: item.itemIndex,
			sourceLabel: item.sourceLabel,
			sourceIdentifier: item.sourceIdentifier,
			detail: catalogMessage("import-failure.no-exercises"),
		});
		return { failures };
	}
	return { failures, item: { ...item, exercises } };
};
