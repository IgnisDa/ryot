import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	conditional,
	countAll,
	countIf,
	dateBucket,
	defineRecipe,
	descending,
	entitySchemaPredicate,
	eq,
	exists,
	first,
	groupAscending,
	gte,
	isNotNull,
	IsoDateString,
	join,
	jsonArrayExists,
	literal,
	measureDescending,
	NullableNumber,
	parameters,
	propertyDate,
	propertyJson,
	propertyNumber,
	propertyText,
	type Recipe,
	reportingTimeZone,
	RowOwnership,
	schemaOwnerPredicate,
	selectedAggregate,
	selectedField,
	selectedInclude,
	selectedMeasure,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import type { PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import { projectionNumber, projectionProperty, workoutDatesSelection } from "./entity-selections";
import {
	exerciseForceSchema,
	exerciseKindSchema,
	exerciseLevelSchema,
	exerciseMechanicSchema,
} from "./exercise-kinds";
import { workoutSetMetric, workoutSetVolume } from "./fitness-metrics";
import { catalogMessage } from "./messages.generated";
import { exerciseEquipmentInclude, exerciseTargetInclude } from "./taxonomy-recipes";
import { ExerciseNotesSchema, ImageLocatorsSchema } from "./workout-details-recipes";
import { membershipField, membershipPropertiesSchema } from "./workout-exercise-recipes";
import { PersonalBestSchema } from "./workout-records";
import { WorkoutSetLotSchema } from "./workout-set";
import { workoutSetOccurrenceJoin } from "./workout-taxonomy-recipes";

type Table = Parameters<typeof column>[0];
const rowLimit = 100;
const nullableString = Schema.NullOr(Schema.String);

export const bestWeightRepThresholds = [1, 5, 8, 12, 30] as const;
const exerciseSets = (
	reference: PluginIdentityReference,
	set: Table,
	exerciseId: Parameters<typeof eq>[1],
) =>
	and(
		schemaOwnerPredicate(set, "eventSchemaPluginId", reference),
		eq(column(set, "entityId"), exerciseId),
		eq(column(set, "eventSchemaSlug"), literal("workout-set")),
	);

const setWorkoutJoin = (set: Table, workout: Table) =>
	join("inner", workout, eq(column(set, "sessionEntityId"), column(workout, "id")));

const workoutOf = (workout: Table) => ({
	workoutId: selectedField(column(workout, "id"), Schema.String),
	workoutName: selectedField(column(workout, "name"), Schema.String),
	workoutStartedAt: selectedField(propertyDate(workout, "startedAt"), nullableString),
});

const numberMeasure = (function_: "sum" | "maximum", expr: Parameters<typeof conditional>[1]) =>
	selectedMeasure({ expr, function: function_ }, NullableNumber);

const bestWeightAtLeast = (set: Table, reps: number) =>
	numberMeasure(
		"maximum",
		conditional(
			and(
				eq(propertyText(set, "exerciseKind"), literal("reps_and_weight")),
				gte(workoutSetMetric(set, "reps"), literal(reps)),
			),
			propertyNumber(set, "weight"),
			literal(null),
		),
	);
const totalsQuery = (reference: PluginIdentityReference, exerciseId: Parameters<typeof eq>[1]) => {
	const set = table("event", "totalsSet");
	const workout = table("entity", "totalsWorkout");
	const [one, five, eight, twelve, thirty] = bestWeightRepThresholds;
	return selectedAggregate(set, {
		joins: [setWorkoutJoin(set, workout)],
		where: and(
			exerciseSets(reference, set, exerciseId),
			entitySchemaPredicate(workout, "workout", reference),
		),
		measures: {
			sets: countAll,
			weightForReps1: bestWeightAtLeast(set, one),
			weightForReps5: bestWeightAtLeast(set, five),
			weightForReps8: bestWeightAtLeast(set, eight),
			weightForReps12: bestWeightAtLeast(set, twelve),
			weightForReps30: bestWeightAtLeast(set, thirty),
			volume: numberMeasure("sum", workoutSetVolume(set)),
			reps: numberMeasure("sum", workoutSetMetric(set, "reps")),
			duration: numberMeasure("sum", workoutSetMetric(set, "duration")),
			distance: numberMeasure("sum", workoutSetMetric(set, "distance")),
			warmUpSets: countIf(eq(propertyText(set, "setLot"), literal("warm_up"))),
			failureSets: countIf(eq(propertyText(set, "setLot"), literal("failure"))),
			lastAt: selectedMeasure(
				{ function: "maximum", expr: propertyDate(workout, "startedAt") },
				nullableString,
			),
			firstAt: selectedMeasure(
				{ function: "minimum", expr: propertyDate(workout, "startedAt") },
				nullableString,
			),
			sessions: selectedMeasure(
				{ function: "countDistinct", expr: column(set, "sessionEntityId") },
				Schema.Finite,
			),
		},
	});
};

const monthsQuery = (
	reference: PluginIdentityReference,
	exerciseId: Parameters<typeof eq>[1],
	timeZone: Parameters<typeof dateBucket>[1]["timeZone"],
) => {
	const set = table("event", "monthsSet");
	const workout = table("entity", "monthsWorkout");
	return selectedAggregate(set, {
		limit: 1000,
		orderBy: [groupAscending("month")],
		joins: [setWorkoutJoin(set, workout)],
		where: and(
			exerciseSets(reference, set, exerciseId),
			entitySchemaPredicate(workout, "workout", reference),
		),
		groupBy: {
			month: selectedField(
				dateBucket(propertyDate(workout, "startedAt"), { timeZone, bucket: "month" }),
				IsoDateString,
			),
		},
		measures: {
			volume: numberMeasure("sum", workoutSetVolume(set)),
			reps: numberMeasure("sum", workoutSetMetric(set, "reps")),
			maxReps: numberMeasure("maximum", workoutSetMetric(set, "reps")),
			maxPace: numberMeasure("maximum", projectionNumber(set, "pace")),
			duration: numberMeasure("sum", workoutSetMetric(set, "duration")),
			distance: numberMeasure("sum", workoutSetMetric(set, "distance")),
			maxOneRm: numberMeasure("maximum", projectionNumber(set, "oneRm")),
			maxWeight: numberMeasure("maximum", propertyNumber(set, "weight")),
			maxDuration: numberMeasure("maximum", workoutSetMetric(set, "duration")),
			sessions: selectedMeasure(
				{ function: "countDistinct", expr: column(set, "sessionEntityId") },
				Schema.Finite,
			),
		},
	});
};
const topWorkoutQuery = (
	reference: PluginIdentityReference,
	exerciseId: Parameters<typeof eq>[1],
) => {
	const set = table("event", "topWorkoutSet");
	const workout = table("entity", "topWorkout");
	return selectedAggregate(set, {
		limit: 1,
		joins: [setWorkoutJoin(set, workout)],
		orderBy: [measureDescending("sessions"), groupAscending("name")],
		groupBy: { name: selectedField(column(workout, "name"), Schema.String) },
		where: and(
			exerciseSets(reference, set, exerciseId),
			entitySchemaPredicate(workout, "workout", reference),
		),
		measures: {
			sessions: selectedMeasure(
				{ function: "countDistinct", expr: column(set, "sessionEntityId") },
				Schema.Finite,
			),
		},
	});
};
const personalBestsQuery = (
	reference: PluginIdentityReference,
	exerciseId: Parameters<typeof eq>[1],
) => {
	const set = table("event", "personalBestSet");
	const workout = table("entity", "personalBestWorkout");
	return selectedRows(set, {
		limit: rowLimit,
		joins: [setWorkoutJoin(set, workout)],
		orderBy: [
			descending(column(set, "occurredAt")),
			descending(propertyNumber(set, "setOrder")),
			descending(column(set, "id")),
		],
		where: and(
			exerciseSets(reference, set, exerciseId),
			entitySchemaPredicate(workout, "workout", reference),
			jsonArrayExists(projectionProperty(set, "personalBests")),
		),
		selection: {
			...workoutOf(workout),
			id: selectedField(column(set, "id"), Schema.String),
			volume: selectedField(workoutSetVolume(set), NullableNumber),
			reps: selectedField(workoutSetMetric(set, "reps"), NullableNumber),
			occurredAt: selectedField(column(set, "occurredAt"), Schema.String),
			oneRm: selectedField(projectionNumber(set, "oneRm"), NullableNumber),
			weight: selectedField(propertyNumber(set, "weight"), NullableNumber),
			duration: selectedField(workoutSetMetric(set, "duration"), NullableNumber),
			distance: selectedField(workoutSetMetric(set, "distance"), NullableNumber),
			exerciseKind: selectedField(propertyText(set, "exerciseKind"), exerciseKindSchema),
			personalBests: selectedField(
				projectionProperty(set, "personalBests"),
				Schema.Array(PersonalBestSchema),
			),
		},
	});
};

const hasExerciseSets = (
	reference: PluginIdentityReference,
	workout: Table,
	set: Table,
	exerciseId: Parameters<typeof eq>[1],
) =>
	exists(set, {
		where: and(
			exerciseSets(reference, set, exerciseId),
			eq(column(set, "sessionEntityId"), column(workout, "id")),
		),
	});
const sessionsQuery = (
	reference: PluginIdentityReference,
	exerciseId: Parameters<typeof eq>[1],
) => {
	const workout = table("entity", "sessionWorkout");
	const existing = table("event", "sessionExistingSet");
	const set = table("event", "sessionSet");
	const occurrence = table("event", "sessionOccurrence");
	const startedAt = propertyDate(workout, "startedAt");
	return selectedRows(workout, {
		limit: 5,
		orderBy: [descending(startedAt), ascending(column(workout, "id"))],
		where: and(
			entitySchemaPredicate(workout, "workout", reference),
			hasExerciseSets(reference, workout, existing, exerciseId),
		),
		selection: {
			id: selectedField(column(workout, "id"), Schema.String),
			name: selectedField(column(workout, "name"), Schema.String),
			...workoutDatesSelection(workout),
		},
		include: {
			sets: selectedInclude(set, {
				limit: rowLimit,
				joins: [workoutSetOccurrenceJoin(set, occurrence)],
				where: and(
					exerciseSets(reference, set, exerciseId),
					eq(column(set, "sessionEntityId"), column(workout, "id")),
				),
				orderBy: [
					ascending(propertyNumber(occurrence, "exerciseOrder")),
					ascending(propertyNumber(set, "setOrder")),
					ascending(column(set, "id")),
				],
				selection: {
					id: selectedField(column(set, "id"), Schema.String),
					reps: selectedField(propertyNumber(set, "reps"), NullableNumber),
					weight: selectedField(propertyNumber(set, "weight"), NullableNumber),
					duration: selectedField(propertyNumber(set, "duration"), NullableNumber),
					distance: selectedField(propertyNumber(set, "distance"), NullableNumber),
					setOrder: selectedField(propertyNumber(set, "setOrder"), NullableNumber),
					exerciseKind: selectedField(propertyText(set, "exerciseKind"), exerciseKindSchema),
					setLot: selectedField(propertyText(set, "setLot"), Schema.NullOr(WorkoutSetLotSchema)),
				},
			}),
		},
	});
};
const setNotesQuery = (
	reference: PluginIdentityReference,
	exerciseId: Parameters<typeof eq>[1],
) => {
	const set = table("event", "noteSet");
	const workout = table("entity", "noteWorkout");
	return selectedRows(set, {
		limit: 20,
		joins: [setWorkoutJoin(set, workout)],
		orderBy: [
			descending(column(set, "occurredAt")),
			descending(propertyNumber(set, "setOrder")),
			descending(column(set, "id")),
		],
		where: and(
			exerciseSets(reference, set, exerciseId),
			entitySchemaPredicate(workout, "workout", reference),
			isNotNull(propertyText(set, "note")),
		),
		selection: {
			...workoutOf(workout),
			id: selectedField(column(set, "id"), Schema.String),
			note: selectedField(propertyText(set, "note"), Schema.String),
			setOrder: selectedField(propertyNumber(set, "setOrder"), NullableNumber),
		},
	});
};
const workoutNotesQuery = (
	reference: PluginIdentityReference,
	exerciseId: Parameters<typeof eq>[1],
) => {
	const workout = table("entity", "notesWorkout");
	const existing = table("event", "notesExistingSet");
	const set = table("event", "notesSet");
	const occurrence = table("event", "notesOccurrence");
	return selectedRows(workout, {
		limit: 20,
		orderBy: [descending(propertyDate(workout, "startedAt")), ascending(column(workout, "id"))],
		where: and(
			entitySchemaPredicate(workout, "workout", reference),
			isNotNull(propertyJson(workout, "exerciseNotes")),
			hasExerciseSets(reference, workout, existing, exerciseId),
		),
		selection: {
			id: selectedField(column(workout, "id"), Schema.String),
			name: selectedField(column(workout, "name"), Schema.String),
			startedAt: selectedField(propertyDate(workout, "startedAt"), nullableString),
			exerciseNotes: selectedField(
				propertyJson(workout, "exerciseNotes"),
				Schema.NullOr(ExerciseNotesSchema),
			),
			exerciseOrder: selectedField(
				first(set, {
					joins: [workoutSetOccurrenceJoin(set, occurrence)],
					select: propertyNumber(occurrence, "exerciseOrder"),
					orderBy: [ascending(propertyNumber(set, "setOrder")), ascending(column(set, "id"))],
					where: and(
						exerciseSets(reference, set, exerciseId),
						eq(column(set, "sessionEntityId"), column(workout, "id")),
					),
				}),
				NullableNumber,
			),
		},
	});
};
const notesQuery = (reference: PluginIdentityReference, exerciseId: Parameters<typeof eq>[1]) => {
	const note = table("event", "exerciseNote");
	return selectedRows(note, {
		limit: rowLimit,
		orderBy: [descending(column(note, "occurredAt")), descending(column(note, "id"))],
		where: and(
			eq(column(note, "entityId"), exerciseId),
			schemaOwnerPredicate(note, "eventSchemaPluginId", reference),
			eq(column(note, "eventSchemaSlug"), literal("review")),
		),
		selection: {
			id: selectedField(column(note, "id"), Schema.String),
			text: selectedField(propertyText(note, "text"), nullableString),
			updatedAt: selectedField(column(note, "updatedAt"), Schema.String),
			occurredAt: selectedField(column(note, "occurredAt"), Schema.String),
			rating: selectedField(propertyNumber(note, "rating"), NullableNumber),
		},
	});
};
const exerciseQuery = (
	reference: PluginIdentityReference,
	exerciseId: Parameters<typeof eq>[1],
) => {
	const exercise = table("entity", "exercise");
	return selectedOptionalRow(exercise, {
		orderBy: [ascending(column(exercise, "id"))],
		include: {
			targets: exerciseTargetInclude(exercise),
			equipment: exerciseEquipmentInclude(exercise),
		},
		where: and(
			eq(column(exercise, "id"), exerciseId),
			entitySchemaPredicate(exercise, "exercise", reference),
		),
		selection: {
			id: selectedField(column(exercise, "id"), Schema.String),
			name: selectedField(column(exercise, "name"), Schema.String),
			ownership: selectedField(column(exercise, "ownership"), RowOwnership),
			kind: selectedField(propertyText(exercise, "kind"), Schema.NullOr(exerciseKindSchema)),
			force: selectedField(propertyText(exercise, "force"), Schema.NullOr(exerciseForceSchema)),
			level: selectedField(propertyText(exercise, "level"), Schema.NullOr(exerciseLevelSchema)),
			images: selectedField(propertyJson(exercise, "images"), Schema.NullOr(ImageLocatorsSchema)),
			mechanic: selectedField(
				propertyText(exercise, "mechanic"),
				Schema.NullOr(exerciseMechanicSchema),
			),
			instructions: selectedField(
				propertyJson(exercise, "instructions"),
				Schema.NullOr(Schema.Array(Schema.String)),
			),
			membershipProperties: selectedField(
				membershipField(exercise, reference, "properties"),
				Schema.NullOr(membershipPropertiesSchema),
			),
		},
	});
};
export const exerciseDetailsRecipe = (input: { readonly reference: PluginIdentityReference }) => {
	const args = parameters({
		fields: {
			exerciseId: {
				type: "string",
				validation: { required: true },
				label: catalogMessage("query-parameter.exercise"),
				description: "Exercise whose recorded history to read",
			},
		},
	});
	return defineRecipe({
		parameters: args.schema,
		map: ({
			notes,
			months,
			totals,
			exercise,
			sessions,
			setNotes,
			topWorkout,
			workoutNotes,
			personalBests,
		}) => {
			return Result.succeed({
				totals,
				notes: notes.items,
				months: months.items,
				sessions: sessions.items,
				setNotes: setNotes.items,
				exercise: exercise ?? null,
				workoutNotes: workoutNotes.items,
				personalBests: personalBests.items,
				topWorkout: topWorkout.items[0] ?? null,
			});
		},
		queries: {
			notes: notesQuery(input.reference, args.value("exerciseId")),
			totals: totalsQuery(input.reference, args.value("exerciseId")),
			exercise: exerciseQuery(input.reference, args.value("exerciseId")),
			sessions: sessionsQuery(input.reference, args.value("exerciseId")),
			setNotes: setNotesQuery(input.reference, args.value("exerciseId")),
			topWorkout: topWorkoutQuery(input.reference, args.value("exerciseId")),
			workoutNotes: workoutNotesQuery(input.reference, args.value("exerciseId")),
			personalBests: personalBestsQuery(input.reference, args.value("exerciseId")),
			months: monthsQuery(input.reference, args.value("exerciseId"), reportingTimeZone),
		},
	});
};
export type ExerciseDetails = Recipe.Success<ReturnType<typeof exerciseDetailsRecipe>>;
