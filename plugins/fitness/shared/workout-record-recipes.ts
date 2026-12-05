import { Result, Schema } from "@ryot-app/plugin-kit/effect";
import {
	and,
	ascending,
	coalesce,
	column,
	count,
	defineRecipe,
	eq,
	foldEventSubjectSelection,
	foldSubjectEventPredicate,
	gt,
	gte,
	inArray,
	IsoDateString,
	join,
	literal,
	lte,
	not,
	or,
	type ParameterExpression,
	parameters,
	type Predicate,
	propertyDate,
	propertyNumber,
	propertyText,
	type Recipe,
	type ScalarExpression,
	schemaOwnerPredicate,
	selectedField,
	selectedRows,
	table,
} from "@ryot-app/plugin-kit/ryotql";
import { EventId } from "@ryot-app/plugin-kit/schema";

import { projectionNumber } from "./entity-selections";
import { type ExerciseKind, exerciseKindSchema } from "./exercise-kinds";
import { catalogMessage } from "./messages.generated";
import {
	exerciseFoldEventSchemaSlugs,
	fitnessFolds,
	type PersonalBest,
	personalBestTypes,
} from "./workout-records";

export const workoutRecordPageSize = 100;
const unorderedLast = 2147483647;

/** Sets after `from` whose personal-best candidate may lie in one of `bounds`; callers recheck by kind. */
export type WorkoutRecordRange = {
	readonly from: string;
	readonly excluded: ReadonlyArray<string>;
	readonly bounds: ReadonlyArray<{
		readonly above: number;
		readonly atMost: number;
		readonly kind: ExerciseKind;
		readonly type: PersonalBest;
	}>;
};

type Table = Parameters<typeof column>[0];

const candidateExpressions: Record<
	PersonalBest,
	(event: Table) => ReturnType<typeof propertyNumber>
> = {
	reps: (event) => propertyNumber(event, "reps"),
	pace: (event) => projectionNumber(event, "pace"),
	time: (event) => propertyNumber(event, "duration"),
	weight: (event) => propertyNumber(event, "weight"),
	one_rm: (event) => projectionNumber(event, "oneRm"),
	volume: (event) => projectionNumber(event, "volume"),
	distance: (event) => propertyNumber(event, "distance"),
};

const candidateExpression = (event: Table, type: PersonalBest) => candidateExpressions[type](event);

const self = { kind: "self" } as const;
const event = table("event", "workoutRecord");
const exercise = table("entity", "exercise");
const workout = table("entity", "workout");

const exerciseParameter = {
	type: "string",
	validation: { required: true },
	description: "Exercise Id for this selection",
	label: catalogMessage("query-parameter.exercise"),
} as const;

const recordSelection = {
	id: selectedField(column(event, "id"), EventId),
	occurredAt: selectedField(column(event, "occurredAt"), IsoDateString),
	sessionEntityId: selectedField(column(event, "sessionEntityId"), Schema.String),
	reps: selectedField(propertyNumber(event, "reps"), Schema.NullOr(Schema.Finite)),
	exerciseKind: selectedField(propertyText(event, "exerciseKind"), exerciseKindSchema),
	weight: selectedField(propertyNumber(event, "weight"), Schema.NullOr(Schema.Finite)),
	setOrder: selectedField(propertyNumber(event, "setOrder"), Schema.NullOr(Schema.Finite)),
	duration: selectedField(propertyNumber(event, "duration"), Schema.NullOr(Schema.Finite)),
	distance: selectedField(propertyNumber(event, "distance"), Schema.NullOr(Schema.Finite)),
	startedAt: selectedField(propertyDate(workout, "startedAt"), Schema.NullOr(IsoDateString)),
	exerciseOrder: selectedField(
		propertyNumber(event, "exerciseOrder"),
		Schema.NullOr(Schema.Finite),
	),
};

const recordRows = <Selection extends typeof recordSelection>(
	exerciseIds: ParameterExpression | readonly ScalarExpression[],
	selection: Selection,
	range?: Predicate,
) =>
	selectedRows(event, {
		selection,
		limit: workoutRecordPageSize,
		joins: [
			join("inner", exercise, eq(column(event, "entityId"), column(exercise, "id"))),
			join("inner", workout, eq(column(event, "sessionEntityId"), column(workout, "id"))),
		],
		orderBy: [
			ascending(column(event, "occurredAt")),
			ascending(propertyDate(workout, "startedAt")),
			ascending(column(event, "sessionEntityId")),
			ascending(coalesce(propertyNumber(event, "exerciseOrder"), literal(unorderedLast))),
			ascending(coalesce(propertyNumber(event, "setOrder"), literal(unorderedLast))),
			ascending(column(event, "id")),
		],
		// `workoutRecordPosition` and `compareWorkoutRecordPositions` follow this order.
		where: and(
			schemaOwnerPredicate(exercise, "entitySchemaPluginId", self),
			schemaOwnerPredicate(workout, "entitySchemaPluginId", self),
			foldSubjectEventPredicate(event, {
				folds: fitnessFolds,
				subjects: exerciseIds,
				eventSchemaSlugs: exerciseFoldEventSchemaSlugs,
			}),
			eq(column(exercise, "entitySchemaSlug"), literal("exercise")),
			eq(column(workout, "entitySchemaSlug"), literal("workout")),
			...(range === undefined ? [] : [range]),
		),
	});

const exercisesParameter = {
	type: "array",
	validation: { required: true },
	description: "Exercise Ids for this selection",
	label: catalogMessage("query-parameter.exercises"),
	items: {
		type: "string",
		description: "Exercise Id",
		label: catalogMessage("query-parameter.exercise"),
	},
} as const;

/** How many sets each exercise has, an upper bound on what `workoutRecordsRecipe` reads of it. */
export const workoutRecordCountsRecipe = (() => {
	const inputParameters = parameters({ fields: { exerciseIds: exercisesParameter } });
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ exercises }) => Result.succeed(exercises.items),
		queries: {
			exercises: selectedRows(exercise, {
				limit: workoutRecordPageSize,
				orderBy: [ascending(column(exercise, "id"))],
				where: inArray(column(exercise, "id"), inputParameters.list("exerciseIds")),
				selection: {
					id: selectedField(column(exercise, "id"), Schema.String),
					count: selectedField(
						count(event, {
							where: foldSubjectEventPredicate(event, {
								folds: fitnessFolds,
								subjects: [column(exercise, "id")],
								eventSchemaSlugs: exerciseFoldEventSchemaSlugs,
							}),
						}),
						Schema.Int,
					),
				},
			}),
		},
	});
})();

/** The exercises' sets, each with the exercises it belongs to, in record order and pages of up to 100. */
export const workoutRecordsRecipe = (() => {
	const inputParameters = parameters({ fields: { exerciseIds: exercisesParameter } });
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ records }) => Result.succeed(records),
		queries: {
			records: recordRows(inputParameters.list("exerciseIds"), {
				...recordSelection,
				...foldEventSubjectSelection(event, fitnessFolds),
			}),
		},
	});
})();

const bound = {
	type: "number",
	defaultValue: 0,
	description: "Personal-best candidate bound",
	label: catalogMessage("query-parameter.value"),
} as const;

/**
 * One exercise's sets after `from`, other than `excluded`, whose candidate for a record type lies in
 * that type's `(above, atMost]`; a type left at its defaults matches no set.
 */
export const workoutRecordRangeRecipe = (() => {
	const inputParameters = parameters({
		fields: {
			timeAbove: bound,
			paceAbove: bound,
			repsAbove: bound,
			timeAtMost: bound,
			paceAtMost: bound,
			repsAtMost: bound,
			one_rmAbove: bound,
			volumeAbove: bound,
			weightAbove: bound,
			one_rmAtMost: bound,
			volumeAtMost: bound,
			weightAtMost: bound,
			distanceAbove: bound,
			distanceAtMost: bound,
			exerciseId: exerciseParameter,
			from: {
				type: "datetime",
				validation: { required: true },
				description: "Earliest set to read",
				label: catalogMessage("query-parameter.from"),
			},
			excluded: {
				type: "array",
				description: "Sets to leave out",
				label: catalogMessage("query-parameter.events"),
				items: {
					type: "string",
					description: "Set ID",
					label: catalogMessage("query-parameter.value"),
				},
			},
		},
	});
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ records }) => Result.succeed(records),
		queries: {
			records: recordRows(
				[inputParameters.value("exerciseId")],
				recordSelection,
				and(
					gte(column(event, "occurredAt"), inputParameters.value("from")),
					inputParameters.whenSet(
						"excluded",
						not(inArray(column(event, "id"), inputParameters.list("excluded"))),
					),
					or(
						...personalBestTypes.map((type) =>
							and(
								gt(candidateExpression(event, type), inputParameters.value(`${type}Above`)),
								lte(candidateExpression(event, type), inputParameters.value(`${type}AtMost`)),
							),
						),
					),
				),
			),
		},
	});
})();

export type WorkoutRecordSet = Recipe.Success<typeof workoutRecordRangeRecipe>["items"][number];

export const WorkoutRecordPosition = Schema.Tuple([
	Schema.String,
	Schema.NullOr(Schema.String),
	Schema.String,
	Schema.Finite,
	Schema.Finite,
	Schema.String,
]);
export type WorkoutRecordPosition = typeof WorkoutRecordPosition.Type;

export const workoutRecordPosition = (set: WorkoutRecordSet): WorkoutRecordPosition => [
	set.occurredAt,
	set.startedAt,
	set.sessionEntityId,
	set.exerciseOrder ?? unorderedLast,
	set.setOrder ?? unorderedLast,
	set.id,
];

const compareText = (left: string, right: string) => {
	if (left === right) {
		return 0;
	}
	return left < right ? -1 : 1;
};

/** Record order: occurrence, workout start (a missing one last), workout, exercise and set order, ID. */
export const compareWorkoutRecordPositions = (
	left: WorkoutRecordPosition,
	right: WorkoutRecordPosition,
) =>
	Date.parse(left[0]) - Date.parse(right[0]) ||
	(left[1] === null || right[1] === null
		? Number(left[1] === null) - Number(right[1] === null)
		: Date.parse(left[1]) - Date.parse(right[1])) ||
	compareText(left[2], right[2]) ||
	left[3] - right[3] ||
	left[4] - right[4] ||
	compareText(left[5], right[5]);

/**
 * The range read's arguments: each record type's widest bound across kinds. Set properties and the
 * fold's projections are stored normalized to `workoutSetScales`, as the fold computes candidates, so
 * the read compares the same values the fold rechecks.
 */
export const workoutRecordRangeArguments = (range: WorkoutRecordRange) => {
	const bounds = new Map<PersonalBest, { above: number; atMost: number }>();
	for (const { type, above, atMost } of range.bounds) {
		const known = bounds.get(type);
		bounds.set(type, {
			above: Math.min(above, known?.above ?? above),
			atMost: Math.max(atMost, known?.atMost ?? atMost),
		});
	}
	return {
		from: range.from,
		...(range.excluded.length === 0 ? {} : { excluded: range.excluded }),
		...Object.fromEntries(
			[...bounds].flatMap(([type, { above, atMost }]) => [
				[`${type}Above`, above],
				[`${type}AtMost`, atMost],
			]),
		),
	};
};

export const workoutStartsRecipe = (() => {
	const inputParameters = parameters({
		fields: {
			workoutIds: {
				type: "array",
				validation: { required: true },
				description: "Workout Ids for this selection",
				label: catalogMessage("query-parameter.workouts"),
				items: {
					type: "string",
					description: "Selection value",
					label: catalogMessage("query-parameter.value"),
				},
			},
		},
	});
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ workouts }) => Result.succeed(workouts),
		queries: {
			workouts: selectedRows(workout, {
				limit: workoutRecordPageSize,
				orderBy: [ascending(column(workout, "id"))],
				selection: {
					id: selectedField(column(workout, "id"), Schema.String),
					startedAt: selectedField(
						propertyDate(workout, "startedAt"),
						Schema.NullOr(IsoDateString),
					),
				},
				where: and(
					schemaOwnerPredicate(workout, "entitySchemaPluginId", self),
					eq(column(workout, "entitySchemaSlug"), literal("workout")),
					inArray(column(workout, "id"), inputParameters.list("workoutIds")),
				),
			}),
		},
	});
})();
