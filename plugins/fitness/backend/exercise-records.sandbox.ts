import { executeRyotqlRecipe, type ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineFold,
	foldChangeImages,
	type FoldEventImage,
	type FoldRun,
	readFoldSubjects,
} from "@ryot-io/plugin-backend-sdk/folds";
import { Array, Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { foldSubjectRows, readAllPages } from "@ryot-io/plugin-kit/ryotql";

import { exerciseKindSchema } from "../shared/exercise-kinds";
import {
	workoutRecordCountsRecipe,
	workoutRecordPageSize,
	workoutRecordRangeArguments,
	workoutRecordRangeRecipe,
	type WorkoutRecordSet,
	workoutRecordsRecipe,
	workoutStartsRecipe,
} from "../shared/workout-record-recipes";
import { exerciseFoldEventSchemaSlugs } from "../shared/workout-records";
import {
	ExerciseRecordsValue,
	replayExerciseRecords,
	updateExerciseRecords,
} from "./exercise-records";

const owner = { kind: "self" } as const;

const SetProperties = Schema.Struct({
	exerciseKind: exerciseKindSchema,
	reps: Schema.optional(Schema.Finite),
	weight: Schema.optional(Schema.Finite),
	duration: Schema.optional(Schema.Finite),
	distance: Schema.optional(Schema.Finite),
	setOrder: Schema.optional(Schema.Finite),
	occurrenceKey: Schema.optional(Schema.Finite),
});

const setOf = Effect.fnUntraced(function* (image: FoldEventImage) {
	const properties = yield* Schema.decodeUnknownEffect(SetProperties)(image.properties);
	return {
		id: image.id,
		occurredAt: image.occurredAt,
		reps: properties.reps ?? null,
		weight: properties.weight ?? null,
		duration: properties.duration ?? null,
		distance: properties.distance ?? null,
		setOrder: properties.setOrder ?? null,
		exerciseKind: properties.exerciseKind,
		occurrenceKey: properties.occurrenceKey ?? null,
	};
});

const setsPage = (
	host: ScriptHost,
	exerciseIds: ReadonlyArray<string>,
	after: string | undefined,
) =>
	executeRyotqlRecipe(
		host.executeRyotql,
		workoutRecordsRecipe,
		{ exerciseIds },
		{ pages: { records: { after } } },
	);

const loadSets = ({ replaying }: FoldRun<ExerciseRecordsValue>, host: ScriptHost) =>
	Effect.gen(function* () {
		const exerciseIds = replaying.map(({ subjectEntityId }) => subjectEntityId);
		return yield* readFoldSubjects({
			pageSize: workoutRecordPageSize,
			loadPage: (ids, after) => setsPage(host, ids, after),
			counts:
				exerciseIds.length === 0
					? []
					: yield* executeRyotqlRecipe(host.executeRyotql, workoutRecordCountsRecipe, {
							exerciseIds,
						}),
		});
	});

const replayed = (sets: ReadonlyArray<WorkoutRecordSet>) => {
	const result = replayExerciseRecords(sets);
	return { changes: [], relationships: [], value: result.value, events: result.events };
};

const replay = (exerciseId: string, host: ScriptHost) =>
	readAllPages((after) => setsPage(host, [exerciseId], after)).pipe(
		Effect.map(({ items }) => replayed(foldSubjectRows([exerciseId], items).get(exerciseId) ?? [])),
	);

export default defineFold({
	load: loadSets,
	value: ExerciseRecordsValue,
	name: "Fold exercise records",
	slug: "fold.exercise-records",
	events: Array.map(exerciseFoldEventSchemaSlugs, (eventSchemaSlug) => ({
		owner,
		eventSchemaSlug,
	})),
	replay: ({ subjectEntityId }, _host, sets) =>
		Effect.succeed(replayed(sets.get(subjectEntityId) ?? [])),
	subjects: [
		{
			owner,
			entitySchemaSlug: "exercise",
			entityProperties: [{ owner, properties: ["startedAt"], entitySchemaSlug: "workout" }],
		},
	],
	update: ({ value, changes, subjectEntityId }, host) =>
		Effect.gen(function* () {
			const { added, retracted } = foldChangeImages(changes);
			// The records read joins each set to its workout, so a set outside one holds no record.
			const performed = added.flatMap((image) =>
				image.sessionEntityId === null ? [] : [{ image, sessionEntityId: image.sessionEntityId }],
			);
			const workoutIds = [...new Set(performed.map(({ sessionEntityId }) => sessionEntityId))];
			const starts = new Map(
				workoutIds.length === 0
					? []
					: (yield* readAllPages((after) =>
							executeRyotqlRecipe(
								host.executeRyotql,
								workoutStartsRecipe,
								{ workoutIds },
								{ pages: { workouts: { after } } },
							),
						)).items.map(({ id, startedAt }) => [id, startedAt] as const),
			);
			if (workoutIds.some((workoutId) => !starts.has(workoutId))) {
				return yield* replay(subjectEntityId, host);
			}
			const updated = yield* updateExerciseRecords({
				value,
				retracted: yield* Effect.forEach(retracted, setOf),
				added: yield* Effect.forEach(performed, ({ image, sessionEntityId }) =>
					Effect.map(setOf(image), (set) => ({
						...set,
						sessionEntityId,
						startedAt: starts.get(sessionEntityId) ?? null,
					})),
				),
				later: (range) =>
					readAllPages((after) =>
						executeRyotqlRecipe(
							host.executeRyotql,
							workoutRecordRangeRecipe,
							{ ...workoutRecordRangeArguments(range), exerciseId: subjectEntityId },
							{ pages: { records: { after } } },
						),
					).pipe(Effect.map(({ items }) => items)),
			});
			return { changes: [], relationships: [], value: updated.value, events: updated.events };
		}),
});
