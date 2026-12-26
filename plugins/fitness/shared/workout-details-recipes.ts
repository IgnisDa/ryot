import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	countAll,
	countIf,
	defineRecipe,
	descending,
	entitySchemaPredicate,
	eq,
	eventProcessing,
	exists,
	first,
	groupAscending,
	isNotNull,
	join,
	literal,
	lt,
	NullableNumber,
	parameters,
	ProjectionProcessing,
	propertyDate,
	propertyJson,
	propertyNumber,
	propertyText,
	type Recipe,
	schemaOwnerPredicate,
	selectedAggregate,
	selectedField,
	selectedInclude,
	selectedOptionalRow,
	selectedRows,
	sumOf,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { LocalAssetLocator, RemoteAssetLocator, S3AssetLocator } from "@ryot-io/plugin-kit/schema";
import type { PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import { projectionNumber, projectionProperty } from "./entity-selections";
import { exerciseKindSchema } from "./exercise-kinds";
import { workoutSetMetric, workoutSetVolume } from "./fitness-metrics";
import { catalogMessage } from "./messages.generated";
import { workoutSelection, workoutTemplateInclude } from "./query-recipes";
import { fitnessFolds, PersonalBestSchema } from "./workout-records";
import { WorkoutSetLotSchema } from "./workout-set";
import { workoutSetOccurrenceJoin, type WorkoutTaxonomy } from "./workout-taxonomy-recipes";
import { DurationUnitSchema } from "./workout-units";

type Table = Parameters<typeof column>[0];
const nullableString = Schema.NullOr(Schema.String);
const order = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const ExerciseNotesSchema = Schema.Array(
	Schema.Struct({ exerciseOrder: order, notes: Schema.Array(Schema.String) }),
);

const SupersetsSchema = Schema.Array(
	Schema.Struct({ color: Schema.String, exercises: Schema.Array(order) }),
);

export const ImageLocatorsSchema = Schema.Array(
	Schema.Union([LocalAssetLocator, RemoteAssetLocator, S3AssetLocator]),
);

const repeatedFromInclude = (workout: Table) => {
	const relationship = table("relationship", "repeatedFromRelationship");
	const repeatedFrom = table("entity", "repeatedFrom");
	return selectedInclude(relationship, {
		limit: 1,
		selection: workoutSelection(repeatedFrom),
		orderBy: [ascending(column(relationship, "id"))],
		joins: [
			join(
				"inner",
				repeatedFrom,
				eq(column(relationship, "targetEntityId"), column(repeatedFrom, "id")),
			),
		],
		where: and(
			eq(column(relationship, "sourceEntityId"), column(workout, "id")),
			eq(
				column(relationship, "relationshipSchemaPluginId"),
				column(workout, "entitySchemaPluginId"),
			),
			eq(column(repeatedFrom, "entitySchemaPluginId"), column(workout, "entitySchemaPluginId")),
			eq(column(relationship, "relationshipSchemaSlug"), literal("workout-repeated-from")),
			eq(column(repeatedFrom, "entitySchemaSlug"), literal("workout")),
		),
	});
};

const setMeasurementsSelection = (set: Table) => ({
	volume: selectedField(workoutSetVolume(set), NullableNumber),
	reps: selectedField(workoutSetMetric(set, "reps"), NullableNumber),
	weight: selectedField(propertyNumber(set, "weight"), NullableNumber),
	duration: selectedField(workoutSetMetric(set, "duration"), NullableNumber),
	distance: selectedField(workoutSetMetric(set, "distance"), NullableNumber),
});

const priorSession = (workout: Table, exercise: Table) => {
	const priorSet = table("event", "priorWorkoutOccurrence");
	const priorWorkout = table("entity", "priorWorkout");
	const priorStartedAt = propertyDate(priorWorkout, "startedAt");
	return first(priorSet, {
		select: column(priorSet, "sessionEntityId"),
		orderBy: [descending(priorStartedAt), ascending(column(priorSet, "sessionEntityId"))],
		joins: [
			join(
				"inner",
				priorWorkout,
				eq(column(priorSet, "sessionEntityId"), column(priorWorkout, "id")),
			),
		],
		where: and(
			eq(column(priorSet, "entityId"), column(exercise, "id")),
			eq(column(priorSet, "eventSchemaPluginId"), column(workout, "entitySchemaPluginId")),
			eq(column(priorWorkout, "entitySchemaPluginId"), column(workout, "entitySchemaPluginId")),
			eq(column(priorSet, "eventSchemaSlug"), literal("workout-exercise")),
			eq(column(priorWorkout, "entitySchemaSlug"), literal("workout")),
			lt(priorStartedAt, propertyDate(workout, "startedAt")),
		),
	});
};
export const workoutDetailsExercisesRecipe = (input: {
	readonly reference: PluginIdentityReference;
}) => {
	const inputParameters = parameters({
		fields: {
			workoutId: {
				type: "string",
				validation: { required: true },
				description: "Workout Id for this selection",
				label: catalogMessage("query-parameter.workout"),
			},
		},
	});
	const workout = table("entity", "workout");
	const exercise = table("entity", "exercise");
	const currentSet = table("event", "currentWorkoutSet");
	const membership = table("relationship", "detailExerciseMembership");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ exercises }) => Result.succeed(exercises),
		queries: {
			exercises: selectedRows(exercise, {
				limit: 100,
				orderBy: [ascending(column(exercise, "id"))],
				joins: [
					join(
						"inner",
						workout,
						and(
							entitySchemaPredicate(workout, "workout", input.reference),
							eq(column(workout, "id"), inputParameters.value("workoutId")),
						),
					),
				],
				where: and(
					eq(column(exercise, "entitySchemaSlug"), literal("exercise")),
					eq(column(exercise, "entitySchemaPluginId"), column(workout, "entitySchemaPluginId")),
					exists(currentSet, {
						where: and(
							eq(column(currentSet, "entityId"), column(exercise, "id")),
							eq(
								column(currentSet, "eventSchemaPluginId"),
								column(workout, "entitySchemaPluginId"),
							),
							eq(column(currentSet, "sessionEntityId"), column(workout, "id")),
							eq(column(currentSet, "eventSchemaSlug"), literal("workout-set")),
						),
					}),
				),
				selection: {
					id: selectedField(column(exercise, "id"), Schema.String),
					name: selectedField(column(exercise, "name"), Schema.String),
					images: selectedField(
						propertyJson(exercise, "images"),
						Schema.NullOr(ImageLocatorsSchema),
					),
					defaultDurationUnit: selectedField(
						first(membership, {
							orderBy: [ascending(column(membership, "id"))],
							select: propertyText(membership, "defaultDurationUnit"),
							where: and(
								schemaOwnerPredicate(membership, "relationshipSchemaPluginId", input.reference),
								eq(column(membership, "relationshipSchemaSlug"), literal("in-fitness-library")),
								eq(column(membership, "sourceEntityId"), column(exercise, "id")),
								eq(column(membership, "ownership"), literal("own")),
							),
						}),
						Schema.NullOr(DurationUnitSchema),
					),
				},
			}),
		},
	});
};
export const workoutDetailsSetsRecipe = (input: {
	readonly reference: PluginIdentityReference;
}) => {
	const inputParameters = parameters({
		fields: {
			workoutId: {
				type: "string",
				validation: { required: true },
				description: "Workout Id for this selection",
				label: catalogMessage("query-parameter.workout"),
			},
		},
	});
	const set = table("event", "workoutSet");
	const exercise = table("entity", "exercise");
	const occurrence = table("event", "detailOccurrence");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ sets }) => Result.succeed(sets),
		queries: {
			sets: selectedRows(set, {
				limit: 100,
				joins: [
					join("inner", exercise, eq(column(set, "entityId"), column(exercise, "id"))),
					workoutSetOccurrenceJoin(set, occurrence),
				],
				orderBy: [
					ascending(propertyNumber(occurrence, "exerciseOrder")),
					ascending(propertyNumber(set, "setOrder")),
					ascending(column(set, "id")),
				],
				where: and(
					schemaOwnerPredicate(set, "eventSchemaPluginId", input.reference),
					entitySchemaPredicate(exercise, "exercise", input.reference),
					eq(column(set, "eventSchemaSlug"), literal("workout-set")),
					eq(column(set, "sessionEntityId"), inputParameters.value("workoutId")),
				),
				selection: {
					...setMeasurementsSelection(set),
					id: selectedField(column(set, "id"), Schema.String),
					note: selectedField(propertyText(set, "note"), nullableString),
					rpe: selectedField(propertyNumber(set, "rpe"), NullableNumber),
					exerciseId: selectedField(column(set, "entityId"), Schema.String),
					oneRm: selectedField(projectionNumber(set, "oneRm"), NullableNumber),
					restTime: selectedField(propertyNumber(set, "restTime"), NullableNumber),
					setOrder: selectedField(propertyNumber(set, "setOrder"), NullableNumber),
					confirmedAt: selectedField(propertyDate(set, "confirmedAt"), nullableString),
					exerciseKind: selectedField(propertyText(set, "exerciseKind"), exerciseKindSchema),
					setLot: selectedField(propertyText(set, "setLot"), Schema.NullOr(WorkoutSetLotSchema)),
					exerciseOrder: selectedField(propertyNumber(occurrence, "exerciseOrder"), NullableNumber),
					personalBests: selectedField(
						projectionProperty(set, "personalBests"),
						Schema.NullOr(Schema.Array(PersonalBestSchema)),
					),
					recordStatus: selectedField(
						eventProcessing(set, {
							alias: "workoutSetBacklog",
							routing: { folds: fitnessFolds, reference: input.reference },
						}),
						ProjectionProcessing,
					),
				},
			}),
		},
	});
};
export const workoutDetailsComparisonsRecipe = (input: {
	readonly reference: PluginIdentityReference;
}) => {
	const args = parameters({
		fields: {
			workoutId: {
				type: "string",
				validation: { required: true },
				description: "Workout Id for this selection",
				label: catalogMessage("query-parameter.workout"),
			},
		},
	});
	const workout = table("entity", "comparisonWorkout");
	const exercise = table("entity", "comparisonExercise");
	const occurrence = table("event", "comparisonOccurrence");
	const priorWorkout = table("entity", "comparisonPriorWorkout");
	const priorSet = table("event", "comparisonSet");
	const reps = workoutSetMetric(priorSet, "reps");
	const duration = workoutSetMetric(priorSet, "duration");
	const distance = workoutSetMetric(priorSet, "distance");
	const volume = workoutSetVolume(priorSet);
	return defineRecipe({
		parameters: args.schema,
		map: ({ comparisons }) =>
			Result.succeed({
				...comparisons,
				items: comparisons.items.map((row) => ({
					startedAt: row.startedAt,
					exerciseId: row.exerciseId,
					reps: row.knownReps === row.sets ? row.reps : null,
					volume: row.knownVolume === row.sets ? row.volume : null,
					distance: row.knownDistance === row.sets ? row.distance : null,
					duration: row.knownDuration === row.sets ? row.duration : null,
				})),
			}),
		queries: {
			comparisons: selectedAggregate(exercise, {
				limit: 100,
				orderBy: [groupAscending("exerciseId")],
				groupBy: {
					exerciseId: selectedField(column(exercise, "id"), Schema.String),
					startedAt: selectedField(propertyDate(priorWorkout, "startedAt"), Schema.String),
				},
				joins: [
					join("inner", workout, eq(column(workout, "id"), args.value("workoutId"))),
					join(
						"inner",
						priorWorkout,
						eq(column(priorWorkout, "id"), priorSession(workout, exercise)),
					),
					join(
						"inner",
						priorSet,
						and(
							eq(column(priorSet, "sessionEntityId"), column(priorWorkout, "id")),
							eq(column(priorSet, "entityId"), column(exercise, "id")),
						),
					),
				],
				measures: {
					sets: countAll,
					reps: sumOf(reps),
					volume: sumOf(volume),
					distance: sumOf(distance),
					duration: sumOf(duration),
					knownReps: countIf(isNotNull(reps)),
					knownDistance: countIf(isNotNull(distance)),
					knownDuration: countIf(isNotNull(duration)),
					knownVolume: countIf(
						and(
							isNotNull(volume),
							eq(
								eventProcessing(priorSet, {
									alias: "comparisonSetBacklog",
									routing: { folds: fitnessFolds, reference: input.reference },
								}),
								literal("ready"),
							),
						),
					),
				},
				where: and(
					entitySchemaPredicate(workout, "workout", input.reference),
					eq(column(workout, "id"), args.value("workoutId")),
					exists(occurrence, {
						where: and(
							eq(column(occurrence, "eventSchemaSlug"), literal("workout-exercise")),
							eq(
								column(occurrence, "eventSchemaPluginId"),
								column(workout, "entitySchemaPluginId"),
							),
							eq(column(occurrence, "entityId"), column(exercise, "id")),
							eq(column(occurrence, "sessionEntityId"), column(workout, "id")),
						),
					}),
					entitySchemaPredicate(exercise, "exercise", input.reference),
					eq(column(priorSet, "eventSchemaSlug"), literal("workout-set")),
					schemaOwnerPredicate(priorSet, "eventSchemaPluginId", input.reference),
				),
			}),
		},
	});
};
export type WorkoutDetailComparison = Recipe.Success<
	ReturnType<typeof workoutDetailsComparisonsRecipe>
>["items"][number];

export const workoutDetailsRecipe = (input: { readonly reference: PluginIdentityReference }) => {
	const inputParameters = parameters({
		fields: {
			workoutId: {
				type: "string",
				validation: { required: true },
				description: "Workout Id for this selection",
				label: catalogMessage("query-parameter.workout"),
			},
		},
	});
	const workout = table("entity", "workout");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ workout: result }) => Result.succeed(result ?? null),
		queries: {
			workout: selectedOptionalRow(workout, {
				orderBy: [ascending(column(workout, "id"))],
				include: {
					repeatedFrom: repeatedFromInclude(workout),
					template: workoutTemplateInclude(workout, 1),
				},
				where: and(
					eq(column(workout, "id"), inputParameters.value("workoutId")),
					entitySchemaPredicate(workout, "workout", input.reference),
				),
				selection: {
					...workoutSelection(workout),
					activeDuration: selectedField(propertyNumber(workout, "activeDuration"), NullableNumber),
					images: selectedField(
						propertyJson(workout, "images"),
						Schema.NullOr(ImageLocatorsSchema),
					),
					videos: selectedField(
						propertyJson(workout, "videos"),
						Schema.NullOr(ImageLocatorsSchema),
					),
					supersets: selectedField(
						propertyJson(workout, "supersets"),
						Schema.NullOr(SupersetsSchema),
					),
					exerciseNotes: selectedField(
						propertyJson(workout, "exerciseNotes"),
						Schema.NullOr(ExerciseNotesSchema),
					),
					exerciseMedia: selectedField(
						propertyJson(workout, "exerciseMedia"),
						Schema.NullOr(
							Schema.Array(
								Schema.Struct({
									exerciseOrder: order,
									images: ImageLocatorsSchema,
									videos: ImageLocatorsSchema,
								}),
							),
						),
					),
				},
			}),
		},
	});
};
export type WorkoutDetails = NonNullable<
	Recipe.Success<ReturnType<typeof workoutDetailsRecipe>>
> & {
	readonly taxonomy: readonly WorkoutTaxonomy[];
	readonly exercises: {
		readonly items: ReadonlyArray<
			DetailsExercise & { readonly sets: Pick<DetailsSetPage, "items"> }
		>;
	};
};
type DetailsSetPage = Recipe.Success<ReturnType<typeof workoutDetailsSetsRecipe>>;
type DetailsExercise = Recipe.Success<
	ReturnType<typeof workoutDetailsExercisesRecipe>
>["items"][number];
