import {
	and,
	column,
	conditional,
	eq,
	foldBacklogPredicate,
	foldedEvents,
	foldStatusMeasures,
	inArray,
	jsonArrayCount,
	literal,
	propertyNumber,
	propertyText,
	schemaOwnerPredicate,
	selectedAggregate,
	table,
} from "@ryot-app/plugin-kit/ryotql";
import { compareCodeUnits, type PluginIdentityReference } from "@ryot-app/plugin-kit/schema";

import { projectionNumber, projectionProperty } from "./entity-selections";
import { exerciseKinds } from "./exercise-kinds";
import type { WorkoutDetails } from "./workout-details-recipes";
import { fitnessFolds } from "./workout-records";
import { requiredWorkoutMeasurementsByKind } from "./workout-set";
import type { ConvertedMeasure } from "./workout-units";

type Table = Parameters<typeof column>[0];

type FitnessCountNoun = "set" | "rep" | "entry" | "workout" | "reading" | "personal_best";

const count = (noun: FitnessCountNoun) => ({ noun, kind: "count" as const });
const seconds = { from: "seconds", kind: "duration" } as const;

export type FitnessMetricUnit =
	| { readonly from: "seconds"; readonly kind: "duration" }
	| { readonly kind: "count"; readonly noun: FitnessCountNoun };

export const fitnessMetricDefinitions = {
	sets: { unit: count("set") },
	volume: { measure: "volume" },
	setDuration: { unit: seconds },
	plannedRest: { unit: seconds },
	calories: { measure: "energy" },
	distance: { measure: "distance" },
	activeDuration: { unit: seconds },
	repetitions: { unit: count("rep") },
	workouts: { unit: count("workout") },
	personalBestSets: { unit: count("set") },
	measurementEntries: { unit: count("entry") },
	personalBests: { unit: count("personal_best") },
	measurementReadings: { unit: count("reading") },
} as const satisfies Record<
	string,
	{ readonly unit: FitnessMetricUnit } | { readonly measure: ConvertedMeasure }
>;

export const workoutSetMetric = (set: Table, metric: "reps" | "distance" | "duration") =>
	conditional(
		inArray(
			propertyText(set, "exerciseKind"),
			exerciseKinds
				.filter((kind) => requiredWorkoutMeasurementsByKind[kind].includes(metric))
				.map(literal),
		),
		propertyNumber(set, metric),
		literal(null),
	);

export const workoutSetVolume = (set: Table) =>
	conditional(
		eq(propertyText(set, "exerciseKind"), literal("reps_and_weight")),
		projectionNumber(set, "volume"),
		literal(null),
	);

export const personalBestAwardCount = (set: Table) =>
	jsonArrayCount(projectionProperty(set, "personalBests"));

export const workoutSetProcessing = (
	reference: PluginIdentityReference,
	where: ReturnType<typeof and> = and(),
) => {
	const set = table("event", "workoutSetProcessing");
	const backlog = table("foldBacklog", "workoutSetBacklog");
	return selectedAggregate(backlog, {
		measures: foldStatusMeasures(backlog),
		where: foldBacklogPredicate(backlog, {
			reference,
			covers: foldedEvents(
				{
					from: set,
					where: and(
						schemaOwnerPredicate(set, "eventSchemaPluginId", reference),
						eq(column(set, "eventSchemaSlug"), literal("workout-set")),
						where,
					),
				},
				{ reference, folds: fitnessFolds },
			),
		}),
	});
};

export const muscleSetWeight = (role: null | string) => {
	if (role === "stabilizer") {
		return 0;
	}
	return role === "secondary" ? 0.5 : 1;
};

type RecordedSet = WorkoutDetails["exercises"]["items"][number]["sets"]["items"][number];

export const summarizeRecordedSets = (sets: readonly RecordedSet[]) => {
	const ready = sets.every((set) => set.recordStatus === "ready");
	const measurement = (metric: "reps" | "duration" | "distance") =>
		sets.reduce(
			(total, set) =>
				total +
				(requiredWorkoutMeasurementsByKind[set.exerciseKind].includes(metric)
					? (set[metric] ?? 0)
					: 0),
			0,
		);
	return {
		sets: sets.length,
		repetitions: measurement("reps"),
		distance: measurement("distance"),
		setDuration: measurement("duration"),
		plannedRest: sets.reduce((total, set) => total + (set.restTime ?? 0), 0),
		personalBestSets: ready
			? sets.filter((set) => (set.personalBests?.length ?? 0) > 0).length
			: null,
		personalBests: ready
			? sets.reduce((total, set) => total + (set.personalBests?.length ?? 0), 0)
			: null,
		volume: ready
			? sets.reduce(
					(total, set) => total + (set.exerciseKind === "reps_and_weight" ? (set.volume ?? 0) : 0),
					0,
				)
			: null,
	};
};

export const elapsedWorkoutSeconds = (startedAt: null | string, endedAt: null | string) => {
	if (startedAt === null || endedAt === null) {
		return null;
	}
	const start = Date.parse(startedAt);
	const end = Date.parse(endedAt);
	return Number.isFinite(start) && Number.isFinite(end) && end >= start
		? (end - start) / 1000
		: null;
};

export type MuscleCount = { readonly id: string; readonly name: string; readonly sets: number };
export type MuscleSource = {
	readonly sets: number;
	readonly targets: readonly {
		readonly id: string;
		readonly name: string;
		readonly role: null | string;
	}[];
};

export const countMuscleSets = (
	sources: readonly MuscleSource[],
	compareText: (left: string, right: string) => number,
): readonly MuscleCount[] => {
	const counts = new Map<string, MuscleCount>();
	for (const source of sources) {
		for (const target of source.targets) {
			const weight = muscleSetWeight(target.role);
			if (weight > 0) {
				counts.set(target.id, {
					id: target.id,
					name: target.name,
					sets: (counts.get(target.id)?.sets ?? 0) + source.sets * weight,
				});
			}
		}
	}
	return [...counts.values()].sort(
		(left, right) =>
			right.sets - left.sets ||
			compareText(left.name, right.name) ||
			compareCodeUnits(left.id, right.id),
	);
};

export const countEquipmentOccurrences = (
	occurrences: readonly (readonly { readonly id: string; readonly name: string }[])[],
	compareText: (left: string, right: string) => number,
) => {
	const counts = new Map<string, { name: string; exercises: number }>();
	for (const equipment of occurrences) {
		for (const { id, name } of equipment) {
			counts.set(id, { name, exercises: (counts.get(id)?.exercises ?? 0) + 1 });
		}
	}
	return [...counts.values()].sort(
		(left, right) => right.exercises - left.exercises || compareText(left.name, right.name),
	);
};
