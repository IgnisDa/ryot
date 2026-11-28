import { DateTime, Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";

import { type ExerciseKind, exerciseKindSchema } from "../shared/exercise-kinds";
import {
	compareWorkoutRecordPositions,
	WorkoutRecordPosition,
	workoutRecordPosition,
	type WorkoutRecordRange,
	type WorkoutRecordSet,
} from "../shared/workout-record-recipes";
import {
	calculateWorkoutSetStatistics,
	type PersonalBest,
	PersonalBestSchema,
	personalBestTypes,
	recordCandidates,
	type WorkoutSetMeasurements,
} from "../shared/workout-records";

const PersonalRecord = Schema.Struct({
	value: Schema.Finite,
	type: PersonalBestSchema,
	kind: exerciseKindSchema,
	position: WorkoutRecordPosition,
});
type PersonalRecord = typeof PersonalRecord.Type;

/** Every set that set a personal best, in set order: the running maximum of each kind and record type. */
export const ExerciseRecordsValue = Schema.Struct({ records: Schema.Array(PersonalRecord) });
export type ExerciseRecordsValue = typeof ExerciseRecordsValue.Type;

type RecordedMeasurements = Pick<WorkoutRecordSet, "reps" | "weight" | "distance" | "duration">;

/** A set's recorded measurements, leaving out the ones it did not record. */
export const measurementsOf = (set: RecordedMeasurements): WorkoutSetMeasurements => ({
	...(set.reps === null ? {} : { reps: set.reps }),
	...(set.weight === null ? {} : { weight: set.weight }),
	...(set.duration === null ? {} : { duration: set.duration }),
	...(set.distance === null ? {} : { distance: set.distance }),
});

const candidatesOf = (set: RecordedMeasurements & Pick<WorkoutRecordSet, "exerciseKind">) =>
	recordCandidates(set.exerciseKind, measurementsOf(set));

const outputOf = (set: WorkoutRecordSet, personalBests: ReadonlyArray<PersonalBest>) => ({
	eventId: set.id,
	properties: {
		...calculateWorkoutSetStatistics(set.exerciseKind, measurementsOf(set)),
		personalBests: [...personalBests],
	},
});

const recordKey = (kind: string, type: string) => `${kind}:${type}`;

/** A candidate sets a personal best when it beats the best of its kind and type so far, which starts at 0. */
const beatsBest = (candidate: number | undefined, best: number | undefined): candidate is number =>
	candidate !== undefined && candidate > (best ?? 0);

/** Awards personal bests over an exercise's whole history. */
export const replayExerciseRecords = (sets: ReadonlyArray<WorkoutRecordSet>) => {
	const sorted = [...sets]
		.map((set) => ({ set, position: workoutRecordPosition(set) }))
		.sort((left, right) => compareWorkoutRecordPositions(left.position, right.position));
	const maxima = new Map<string, number>();
	const records: Array<PersonalRecord> = [];
	const events = sorted.map(({ set, position }) => {
		const candidates = candidatesOf(set);
		const personalBests = personalBestTypes.filter((type) => {
			const candidate = candidates[type];
			const key = recordKey(set.exerciseKind, type);
			if (!beatsBest(candidate, maxima.get(key))) {
				return false;
			}
			maxima.set(key, candidate);
			records.push({ type, position, value: candidate, kind: set.exerciseKind });
			return true;
		});
		return outputOf(set, personalBests);
	});
	return { events, value: { records } satisfies ExerciseRecordsValue };
};

/** A set that left the exercise's history, as its change image holds it. */
export type RetractedSet = Pick<
	WorkoutRecordSet,
	"id" | "reps" | "weight" | "distance" | "duration" | "occurredAt" | "exerciseKind"
>;

type Walked = { readonly set: WorkoutRecordSet; readonly position: WorkoutRecordPosition };

/**
 * Updates personal bests after sets were added or retracted. The records before the earliest change stand,
 * so each running maximum resumes from them; a later set's best can only flip when its candidate lies
 * between that maximum and the largest changed candidate, so only those sets are read.
 */
export const updateExerciseRecords = Effect.fn("updateExerciseRecords")(function* <E, R>(input: {
	readonly value: ExerciseRecordsValue;
	readonly added: ReadonlyArray<WorkoutRecordSet>;
	readonly retracted: ReadonlyArray<RetractedSet>;
	readonly later: (
		request: WorkoutRecordRange,
	) => Effect.Effect<ReadonlyArray<WorkoutRecordSet>, E, R>;
}) {
	const changed = [...input.added, ...input.retracted];
	const first = changed.reduce<null | number>(
		(earliest, { occurredAt }) =>
			earliest === null ? Date.parse(occurredAt) : Math.min(earliest, Date.parse(occurredAt)),
		null,
	);
	if (first === null) {
		return { events: [], value: input.value };
	}
	const changedIds = new Set<string>(changed.map(({ id }) => id));
	const before = (record: PersonalRecord) => Date.parse(record.position[0]) < first;
	const standing = input.value.records.filter((record) => before(record));
	const maximumBefore = new Map<string, number>();
	for (const record of standing) {
		maximumBefore.set(recordKey(record.kind, record.type), record.value);
	}
	const changedMaximum = new Map<
		string,
		{ value: number; kind: ExerciseKind; type: PersonalBest }
	>();
	for (const set of changed) {
		const candidates = candidatesOf(set);
		for (const type of personalBestTypes) {
			const value = candidates[type];
			const key = recordKey(set.exerciseKind, type);
			if (beatsBest(value, changedMaximum.get(key)?.value)) {
				changedMaximum.set(key, { type, value, kind: set.exerciseKind });
			}
		}
	}
	const bounds = [...changedMaximum.entries()].flatMap(([key, { kind, type, value }]) => {
		const above = maximumBefore.get(key) ?? 0;
		return value > above ? [{ kind, type, above, atMost: value }] : [];
	});
	const walkedTypes = new Set(bounds.map(({ kind, type }) => recordKey(kind, type)));
	const inBounds = (set: WorkoutRecordSet) => {
		const candidates = candidatesOf(set);
		return bounds.some(({ kind, type, above, atMost }) => {
			const candidate = candidates[type];
			return (
				kind === set.exerciseKind &&
				candidate !== undefined &&
				candidate > above &&
				candidate <= atMost
			);
		});
	};
	const read =
		bounds.length === 0
			? []
			: (yield* input.later({
					bounds,
					excluded: [...changedIds],
					from: DateTime.formatIso(DateTime.makeUnsafe(first)),
				})).filter((set) => !changedIds.has(set.id) && inBounds(set));
	const walked: ReadonlyArray<Walked> = [...input.added, ...read]
		.map((set) => ({ set, position: workoutRecordPosition(set) }))
		.sort((left, right) => compareWorkoutRecordPositions(left.position, right.position));
	const readIds = new Set<string>(read.map(({ id }) => id));
	const carriers = input.value.records.filter(
		(record) =>
			!before(record) &&
			!changedIds.has(record.position[5]) &&
			!(readIds.has(record.position[5]) && walkedTypes.has(recordKey(record.kind, record.type))),
	);
	const awarded = new Map<string, Set<PersonalBest>>();
	const records: Array<PersonalRecord> = [...standing, ...carriers];
	for (const key of walkedTypes) {
		const { kind, type } = bounds.find((bound) => recordKey(bound.kind, bound.type) === key) ?? {};
		if (kind === undefined || type === undefined) {
			continue;
		}
		const steps = [
			...walked
				.filter(({ set }) => set.exerciseKind === kind)
				.map(({ set, position }) => ({ set, position, value: candidatesOf(set)[type] })),
			...carriers
				.filter((record) => record.kind === kind && record.type === type)
				.map((record) => ({ set: null, value: record.value, position: record.position })),
		].sort((left, right) => compareWorkoutRecordPositions(left.position, right.position));
		let running = maximumBefore.get(key) ?? 0;
		for (const step of steps) {
			if (step.value === undefined) {
				continue;
			}
			if (step.set !== null && beatsBest(step.value, running)) {
				const types = awarded.get(step.set.id) ?? new Set();
				types.add(type);
				awarded.set(step.set.id, types);
				records.push({ kind, type, value: step.value, position: step.position });
			}
			running = Math.max(running, step.value);
		}
	}
	const held = new Set(
		input.value.records.map((record) => recordKey(record.position[5], record.type)),
	);
	const events = walked.map(({ set }) =>
		outputOf(
			set,
			personalBestTypes.filter((type) =>
				walkedTypes.has(recordKey(set.exerciseKind, type))
					? awarded.get(set.id)?.has(type) === true
					: !changedIds.has(set.id) && held.has(recordKey(set.id, type)),
			),
		),
	);
	return {
		events,
		value: {
			records: records.sort(
				(left, right) =>
					compareWorkoutRecordPositions(left.position, right.position) ||
					personalBestTypes.indexOf(left.type) - personalBestTypes.indexOf(right.type),
			),
		} satisfies ExerciseRecordsValue,
	};
});
