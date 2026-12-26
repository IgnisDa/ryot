import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	castDate,
	coalesce,
	column,
	contains,
	count,
	countAll,
	countDistinct,
	countIf,
	dateAdd,
	dateBucket,
	defineRecipe,
	descending,
	entitySchemaPredicate,
	eq,
	exists,
	expressionPeriodPredicate,
	filter,
	first,
	groupAscending,
	gt,
	gte,
	inArray,
	isNotNull,
	IsoDateString,
	join,
	jsonArrayExists,
	literal,
	localDate,
	lt,
	now,
	NullableNumber,
	parameters,
	type Predicate,
	ProjectionProcessing,
	projectionProcessing,
	propertyDate,
	propertyNumber,
	propertyText,
	type Recipe,
	relationshipSchemaPredicate,
	reportingParameterFields,
	reportingPeriodPredicate,
	reportingTimeZone,
	type ScalarExpression,
	schemaOwnerPredicate,
	selectedAggregate,
	selectedField,
	selectedInclude,
	type SelectedMeasureRow,
	selectedRows,
	selectedRowsSource,
	sum,
	sumOf,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import type { PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import { projectionNumber, projectionProperty } from "./entity-selections";
import { exerciseKindSchema } from "./exercise-kinds";
import { personalBestAwardCount, workoutSetVolume } from "./fitness-metrics";
import { catalogMessage } from "./messages.generated";
import { workoutTemplateInclude } from "./query-recipes";
import { exerciseTargetInclude } from "./taxonomy-recipes";
import { fitnessFolds } from "./workout-records";
import {
	muscleRoleSetWeight,
	occurrenceHasTaxonomy,
	occurrenceSets,
	recordedTargetRole,
} from "./workout-taxonomy-recipes";

type Reference = PluginIdentityReference;
type Table = Parameters<typeof column>[0];
type Range = (at: ScalarExpression) => Predicate;
type WorkoutFilterPredicate = ReturnType<typeof and>;
const nullableString = Schema.NullOr(Schema.String);
const templateSlug = "workout-to-workout-template";

export const startedAt = (workout: Table) => propertyDate(workout, "startedAt");

const workoutSets = (set: Table, workout: Table) =>
	and(
		eq(column(set, "sessionEntityId"), column(workout, "id")),
		eq(column(set, "eventSchemaPluginId"), column(workout, "entitySchemaPluginId")),
		eq(column(set, "eventSchemaSlug"), literal("workout-set")),
	);

export const workoutTotals = (workout: Table, setAlias: string) => {
	const set = table("event", setAlias);
	const sets = workoutSets(set, workout);
	return {
		setCount: count(set, { where: sets }),
		personalBests: sum(set, personalBestAwardCount(set), { where: sets }),
		exerciseCount: countDistinct(set, propertyNumber(set, "occurrenceKey"), { where: sets }),
	};
};

const LIST_WORKOUT_ALIAS = "workout";
const WEEKS_ALIAS = "weeks";
const rangeWorkoutAlias = (alias: string) => `${alias}Workout`;
const workoutWhere = (
	workout: Table,
	reference: Reference,
	search: ScalarExpression = literal(""),
	where: WorkoutFilterPredicate = and(),
) =>
	and(
		entitySchemaPredicate(workout, "workout", reference),
		contains(column(workout, "name"), search),
		where,
	);

const workoutProcessing = (workout: Table, reference: Reference) => {
	const set = table("event", "processingWorkoutSet");
	return selectedField(
		projectionProcessing({
			alias: "processingWorkoutBacklog",
			routing: { reference, folds: fitnessFolds },
			events: { from: set, where: workoutSets(set, workout) },
		}),
		ProjectionProcessing,
	);
};

const workoutVolume = (workout: Table) => {
	const set = table("event", "volumeWorkoutSet");
	const sets = workoutSets(set, workout);
	return selectedField(sum(set, workoutSetVolume(set), { where: sets }), NullableNumber);
};

const repeatedFromId = (workout: Table, reference: Reference) => {
	const relationship = table("relationship", "listRepeatedFrom");
	return first(relationship, {
		select: column(relationship, "targetEntityId"),
		orderBy: [ascending(column(relationship, "id"))],
		where: and(
			eq(column(relationship, "sourceEntityId"), column(workout, "id")),
			relationshipSchemaPredicate(relationship, "workout-repeated-from", reference),
		),
	});
};

const previousTemplateWorkoutId = (workout: Table, reference: Reference) => {
	const link = table("relationship", "listTemplateLink");
	const priorLink = table("relationship", "listPriorTemplateLink");
	const prior = table("entity", "listPriorWorkout");
	return first(priorLink, {
		select: column(prior, "id"),
		orderBy: [descending(startedAt(prior)), descending(column(prior, "id"))],
		joins: [
			join("inner", link, eq(column(link, "targetEntityId"), column(priorLink, "targetEntityId"))),
			join("inner", prior, eq(column(priorLink, "sourceEntityId"), column(prior, "id"))),
		],
		where: and(
			eq(column(link, "sourceEntityId"), column(workout, "id")),
			relationshipSchemaPredicate(link, templateSlug, reference),
			relationshipSchemaPredicate(priorLink, templateSlug, reference),
			entitySchemaPredicate(prior, "workout", reference),
			lt(startedAt(prior), startedAt(workout)),
		),
	});
};

const highest = (value: ScalarExpression) => descending(coalesce(value, literal(-1)));

const workoutExercisesInclude = (workout: Table) => {
	const exercise = table("entity", "listWorkoutExercise");
	const occurrence = table("event", "listWorkoutOccurrence");
	const sets = (alias: string) => {
		const set = table("event", alias);
		return { set, where: occurrenceSets(set, occurrence) };
	};
	const best = sets("listBestSet");
	const counted = sets("listCountedSet");
	const recorded = sets("listRecordSet");
	return selectedInclude(occurrence, {
		limit: 100,
		joins: [join("inner", exercise, eq(column(occurrence, "entityId"), column(exercise, "id")))],
		orderBy: [
			ascending(propertyNumber(occurrence, "exerciseOrder")),
			ascending(column(occurrence, "id")),
		],
		selection: {
			id: selectedField(column(occurrence, "id"), Schema.String),
			name: selectedField(column(exercise, "name"), Schema.String),
			setCount: selectedField(count(counted.set, { where: counted.where }), Schema.Finite),
			recordSets: selectedField(
				count(recorded.set, {
					where: and(
						recorded.where,
						jsonArrayExists(projectionProperty(recorded.set, "personalBests")),
					),
				}),
				Schema.Finite,
			),
		},
		where: and(
			eq(column(occurrence, "sessionEntityId"), column(workout, "id")),
			eq(column(occurrence, "eventSchemaPluginId"), column(workout, "entitySchemaPluginId")),
			eq(column(exercise, "entitySchemaPluginId"), column(workout, "entitySchemaPluginId")),
			eq(column(occurrence, "eventSchemaSlug"), literal("workout-exercise")),
			eq(column(exercise, "entitySchemaSlug"), literal("exercise")),
			exists(counted.set, { where: counted.where }),
		),
		include: {
			best: selectedInclude(best.set, {
				limit: 1,
				where: best.where,
				orderBy: [
					highest(projectionNumber(best.set, "oneRm")),
					highest(propertyNumber(best.set, "weight")),
					highest(propertyNumber(best.set, "distance")),
					highest(propertyNumber(best.set, "duration")),
					highest(propertyNumber(best.set, "reps")),
					ascending(propertyNumber(best.set, "setOrder")),
				],
				selection: {
					reps: selectedField(propertyNumber(best.set, "reps"), NullableNumber),
					weight: selectedField(propertyNumber(best.set, "weight"), NullableNumber),
					duration: selectedField(propertyNumber(best.set, "duration"), NullableNumber),
					distance: selectedField(propertyNumber(best.set, "distance"), NullableNumber),
					exerciseKind: selectedField(propertyText(best.set, "exerciseKind"), exerciseKindSchema),
				},
			}),
		},
	});
};
const workoutComparisonSelection = (workout: Table) => ({
	volume: workoutVolume(workout),
	id: selectedField(column(workout, "id"), Schema.String),
	startedAt: selectedField(startedAt(workout), nullableString),
});
const workoutMuscleSummary = (workout: Table, reference: Reference) => {
	const target = table("entity", "cardMuscleTarget");
	const occurrence = table("event", "cardMuscleOccurrence");
	const set = table("event", "cardMuscleSet");
	const occurrenceWhere = and(
		schemaOwnerPredicate(occurrence, "eventSchemaPluginId", reference),
		eq(column(occurrence, "eventSchemaSlug"), literal("workout-exercise")),
		eq(column(occurrence, "sessionEntityId"), column(workout, "id")),
		occurrenceHasTaxonomy(occurrence, target, "targets"),
		gt(muscleRoleSetWeight(recordedTargetRole(occurrence, target)), literal(0)),
	);
	const where = and(
		entitySchemaPredicate(target, "exercise-target", reference),
		exists(occurrence, { where: occurrenceWhere }),
	);
	const sets = coalesce(
		sum(set, muscleRoleSetWeight(recordedTargetRole(occurrence, target)), {
			where: occurrenceWhere,
			joins: [join("inner", occurrence, occurrenceSets(set, occurrence))],
		}),
		literal(0),
	);
	return {
		count: selectedField(count(target, { where }), Schema.Finite),
		include: selectedInclude(target, {
			where,
			limit: 3,
			orderBy: [
				descending(sets),
				ascending(column(target, "name")),
				ascending(column(target, "id")),
			],
			selection: {
				sets: selectedField(sets, Schema.Finite),
				id: selectedField(column(target, "id"), Schema.String),
				name: selectedField(column(target, "name"), Schema.String),
			},
		}),
	};
};
const workoutCardSource = (workout: Table, reference: Reference) => {
	const totals = workoutTotals(workout, "listTotalsSet");
	const muscles = workoutMuscleSummary(workout, reference);
	return selectedRowsSource(workout, {
		include: {
			muscles: muscles.include,
			exercises: workoutExercisesInclude(workout),
			template: workoutTemplateInclude(workout, 1),
			comparisons: selectedInclude(table("entity", "presentationComparison"), {
				limit: 1,
				orderBy: [ascending(column(table("entity", "presentationComparison"), "id"))],
				selection: workoutComparisonSelection(table("entity", "presentationComparison")),
				where: and(
					entitySchemaPredicate(table("entity", "presentationComparison"), "workout", reference),
					eq(
						column(table("entity", "presentationComparison"), "id"),
						coalesce(
							repeatedFromId(workout, reference),
							previousTemplateWorkoutId(workout, reference),
						),
					),
				),
			}),
		},
		selection: {
			muscleCount: muscles.count,
			volume: workoutVolume(workout),
			processing: workoutProcessing(workout, reference),
			setCount: selectedField(totals.setCount, Schema.Finite),
			name: selectedField(column(workout, "name"), Schema.String),
			startedAt: selectedField(startedAt(workout), nullableString),
			entityId: selectedField(column(workout, "id"), Schema.String),
			exerciseCount: selectedField(totals.exerciseCount, Schema.Finite),
			personalBests: selectedField(totals.personalBests, NullableNumber),
			endedAt: selectedField(propertyDate(workout, "endedAt"), nullableString),
			repeatedFromId: selectedField(repeatedFromId(workout, reference), nullableString),
			activeDuration: selectedField(propertyNumber(workout, "activeDuration"), NullableNumber),
			previousTemplateWorkoutId: selectedField(
				previousTemplateWorkoutId(workout, reference),
				nullableString,
			),
		},
	});
};
export const workoutPresentationSource = () =>
	workoutCardSource(table("entity", "entity"), { kind: "self" });
export const workoutCardsRecipe = (structural: { readonly reference: Reference }) => {
	const args = parameters({
		fields: {
			search: {
				type: "string",
				defaultValue: "",
				description: "Workout name contains this text",
				label: catalogMessage("query-parameter.search"),
			},
			workoutIds: {
				type: "array",
				description: "IDs to include",
				label: catalogMessage("query-parameter.workouts"),
				items: {
					type: "string",
					description: "Selected entity ID",
					label: catalogMessage("query-parameter.id"),
				},
			},
		},
	});
	const input = { filter: filter(), search: args.value("search"), reference: structural.reference };
	const workout = table("entity", LIST_WORKOUT_ALIAS);
	return defineRecipe({
		parameters: args.schema,
		controls: {
			filter: {
				kind: "browse",
				alias: LIST_WORKOUT_ALIAS,
				schemas: [{ slug: "workout", owner: structural.reference }],
			},
		},
		map: ({ workouts }) =>
			Result.succeed({
				...workouts,
				items: workouts.items.map(({ template, exercises, ...item }) => ({
					...item,
					exercises: exercises.items,
					template: template.items[0] ?? null,
				})),
			}),
		queries: {
			workouts: workoutCardSource(workout, input.reference).query({
				limit: 20,
				orderBy: [descending(startedAt(workout)), descending(column(workout, "id"))],
				where: and(
					workoutWhere(workout, input.reference, input.search, input.filter),
					args.whenSet("workoutIds", inArray(column(workout, "id"), args.list("workoutIds"))),
				),
			}),
		},
	});
};
export const workoutCountRecipe = (structural: { readonly reference: Reference }) => {
	const args = parameters({
		fields: {
			search: {
				type: "string",
				defaultValue: "",
				description: "Workout name contains this text",
				label: catalogMessage("query-parameter.search"),
			},
			workoutIds: {
				type: "array",
				description: "IDs to include",
				label: catalogMessage("query-parameter.workouts"),
				items: {
					type: "string",
					description: "Selected entity ID",
					label: catalogMessage("query-parameter.id"),
				},
			},
		},
	});
	const input = { filter: filter(), search: args.value("search"), reference: structural.reference };
	const workout = table("entity", LIST_WORKOUT_ALIAS);
	return defineRecipe({
		parameters: args.schema,
		map: ({ total }) => Result.succeed(total.workouts),
		controls: {
			filter: {
				kind: "browse",
				alias: LIST_WORKOUT_ALIAS,
				schemas: [{ slug: "workout", owner: structural.reference }],
			},
		},
		queries: {
			total: selectedAggregate(workout, {
				measures: { workouts: countAll },
				where: workoutWhere(workout, input.reference, input.search, input.filter),
			}),
		},
	});
};
export const workoutIdsRecipe = (structural: { readonly reference: Reference }) => {
	const args = parameters({
		fields: {
			search: {
				type: "string",
				defaultValue: "",
				description: "Workout name contains this text",
				label: catalogMessage("query-parameter.search"),
			},
			workoutIds: {
				type: "array",
				description: "IDs to include",
				label: catalogMessage("query-parameter.workouts"),
				items: {
					type: "string",
					description: "Selected entity ID",
					label: catalogMessage("query-parameter.id"),
				},
			},
		},
	});
	const input = { filter: filter(), search: args.value("search"), reference: structural.reference };
	const workout = table("entity", LIST_WORKOUT_ALIAS);
	return defineRecipe({
		parameters: args.schema,
		map: ({ workoutIds }) =>
			Result.succeed({
				pageInfo: workoutIds.pageInfo,
				items: workoutIds.items.map(({ entityId }) => entityId),
			}),
		controls: {
			filter: {
				kind: "browse",
				alias: LIST_WORKOUT_ALIAS,
				schemas: [{ slug: "workout", owner: structural.reference }],
			},
		},
		queries: {
			workoutIds: selectedRows(workout, {
				limit: 100,
				orderBy: [ascending(column(workout, "id"))],
				where: workoutWhere(workout, input.reference, input.search, input.filter),
				selection: { entityId: selectedField(column(workout, "id"), Schema.String) },
			}),
		},
	});
};
export const workoutExerciseTargetsRecipe = (structural: { readonly reference: Reference }) => {
	const args = parameters({
		fields: {
			exerciseIds: {
				type: "array",
				description: "IDs to include",
				validation: { required: true },
				label: catalogMessage("query-parameter.exercises"),
				items: {
					type: "string",
					description: "Selected entity ID",
					label: catalogMessage("query-parameter.id"),
				},
			},
		},
	});
	const input = { reference: structural.reference };
	const exercise = table("entity", "exercise");
	return defineRecipe({
		parameters: args.schema,
		map: ({ exercises }) =>
			Result.succeed({
				pageInfo: exercises.pageInfo,
				items: exercises.items.map(({ id, targets }) => ({ id, targets: targets.items })),
			}),
		queries: {
			exercises: selectedRows(exercise, {
				limit: 100,
				orderBy: [ascending(column(exercise, "id"))],
				include: { targets: exerciseTargetInclude(exercise) },
				selection: { id: selectedField(column(exercise, "id"), Schema.String) },
				where: and(
					entitySchemaPredicate(exercise, "exercise", input.reference),
					inArray(column(exercise, "id"), args.list("exerciseIds")),
				),
			}),
		},
	});
};
export const workoutMeasures = (workout: Table) => ({
	workouts: countAll,
	activeDuration: sumOf(propertyNumber(workout, "activeDuration")),
	timedWorkouts: countIf(isNotNull(propertyNumber(workout, "activeDuration"))),
});

export const setMeasures = (set: Table) => ({
	volume: sumOf(workoutSetVolume(set)),
	personalBests: sumOf(personalBestAwardCount(set)),
});

export const workoutRangeSources = (
	reference: Reference,
	range: Range,
	alias: string,
	search: ScalarExpression = literal(""),
	predicate?: WorkoutFilterPredicate,
) => {
	const workout = table("entity", rangeWorkoutAlias(alias));
	const set = table("event", `${alias}Set`);
	const occurrence = table("event", `${alias}Occurrence`);
	const workouts = workoutWhere(workout, reference, search, predicate);
	return {
		set,
		workout,
		occurrence,
		setStartedAt: column(occurrence, "occurredAt"),
		workoutWhere: and(workouts, range(startedAt(workout))),
		setWhere: and(
			schemaOwnerPredicate(set, "eventSchemaPluginId", reference),
			eq(column(set, "eventSchemaSlug"), literal("workout-set")),
		),
		setJoins: [
			join(
				"inner",
				occurrence,
				and(
					eq(column(occurrence, "eventSchemaSlug"), literal("workout-exercise")),
					occurrenceSets(set, occurrence),
					range(column(occurrence, "occurredAt")),
				),
			),
			join(
				"inner",
				workout,
				and(eq(column(set, "sessionEntityId"), column(workout, "id")), workouts),
			),
		],
	};
};

const rangeTotals = (reference: Reference, range: Range, alias: string) => {
	const sources = workoutRangeSources(reference, range, alias);
	return [
		selectedAggregate(sources.workout, {
			where: sources.workoutWhere,
			measures: workoutMeasures(sources.workout),
		}),
		selectedAggregate(sources.set, {
			joins: sources.setJoins,
			where: sources.setWhere,
			measures: setMeasures(sources.set),
		}),
	] as const;
};

const rangeBuckets = (
	reference: Reference,
	range: {
		readonly period: Range;
		readonly bucket: "day" | "week";
		readonly search: ScalarExpression;
		readonly filter?: undefined | WorkoutFilterPredicate;
		readonly timeZone: Parameters<typeof dateBucket>[1]["timeZone"];
	},
	alias: string,
) => {
	const sources = workoutRangeSources(reference, range.period, alias, range.search, range.filter);
	const groupBy = (at: Parameters<typeof dateBucket>[0]) => ({
		at: selectedField(
			dateBucket(at, { bucket: range.bucket, timeZone: range.timeZone }),
			IsoDateString,
		),
	});
	return [
		selectedAggregate(sources.workout, {
			limit: 400,
			where: sources.workoutWhere,
			orderBy: [groupAscending("at")],
			measures: workoutMeasures(sources.workout),
			groupBy: groupBy(startedAt(sources.workout)),
		}),
		selectedAggregate(sources.set, {
			limit: 400,
			joins: sources.setJoins,
			where: sources.setWhere,
			orderBy: [groupAscending("at")],
			measures: setMeasures(sources.set),
			groupBy: groupBy(sources.setStartedAt),
		}),
	] as const;
};

type SetTotals = SelectedMeasureRow<ReturnType<typeof setMeasures>>;
type WorkoutTotals = SelectedMeasureRow<ReturnType<typeof workoutMeasures>>;

const combineTotals = (workouts: WorkoutTotals, sets: SetTotals) => ({
	...workouts,
	volume: sets.volume ?? 0,
	personalBests: sets.personalBests ?? 0,
	activeDuration: workouts.activeDuration,
	timedWorkouts: workouts.timedWorkouts ?? 0,
});

const combineBuckets = (
	workouts: { readonly items: readonly (WorkoutTotals & { readonly at: string })[] },
	sets: { readonly items: readonly (SetTotals & { readonly at: string })[] },
) => {
	const setTotals = new Map(sets.items.map((item) => [item.at, item]));
	return workouts.items.map(({ at, ...item }) => ({
		at,
		...combineTotals(item, setTotals.get(at) ?? { volume: null, personalBests: null }),
	}));
};
export const workoutWeeksRecipe = (structural: { readonly reference: Reference }) => {
	const args = parameters({
		fields: {
			search: {
				type: "string",
				defaultValue: "",
				description: "Workout name contains this text",
				label: catalogMessage("query-parameter.search"),
			},
			startAt: {
				type: "datetime",
				validation: { required: true },
				description: "Loaded span start",
				label: catalogMessage("query-parameter.from"),
			},
			endAt: {
				type: "datetime",
				validation: { required: true },
				description: "Loaded span exclusive end",
				label: catalogMessage("query-parameter.until"),
			},
		},
	});
	const input = {
		filter: filter(),
		timeZone: reportingTimeZone,
		search: args.value("search"),
		reference: structural.reference,
		period: (at: ScalarExpression) =>
			expressionPeriodPredicate(at, { endAt: args.value("endAt"), startAt: args.value("startAt") }),
	};
	const [workouts, sets] = rangeBuckets(input.reference, { ...input, bucket: "week" }, WEEKS_ALIAS);
	return defineRecipe({
		parameters: args.schema,
		queries: { sets, workouts },
		map: (results) => Result.succeed(combineBuckets(results.workouts, results.sets)),
		controls: {
			filter: {
				kind: "browse",
				alias: rangeWorkoutAlias(WEEKS_ALIAS),
				schemas: [{ slug: "workout", owner: structural.reference }],
			},
		},
	});
};
const latestRecordQuery = (reference: Reference, range: Range) => {
	const sources = workoutRangeSources(reference, range, "record");
	const exercise = table("entity", "recordExercise");
	return selectedRows(sources.set, {
		limit: 1,
		orderBy: [descending(column(sources.set, "occurredAt")), descending(column(sources.set, "id"))],
		where: and(sources.setWhere, jsonArrayExists(projectionProperty(sources.set, "personalBests"))),
		joins: [
			...sources.setJoins,
			join("inner", exercise, eq(column(sources.set, "entityId"), column(exercise, "id"))),
		],
		selection: {
			exerciseName: selectedField(column(exercise, "name"), Schema.String),
			reps: selectedField(propertyNumber(sources.set, "reps"), NullableNumber),
			weight: selectedField(propertyNumber(sources.set, "weight"), NullableNumber),
			distance: selectedField(propertyNumber(sources.set, "distance"), NullableNumber),
			duration: selectedField(propertyNumber(sources.set, "duration"), NullableNumber),
			exerciseKind: selectedField(propertyText(sources.set, "exerciseKind"), exerciseKindSchema),
		},
	});
};
export const workoutSummaryRecipe = (structural: { readonly reference: Reference }) => {
	const args = parameters({ fields: { ...reportingParameterFields } });
	const input = {
		timeZone: reportingTimeZone,
		reference: structural.reference,
		current: (at: ScalarExpression) => reportingPeriodPredicate(at, "current"),
		previous: (at: ScalarExpression) => reportingPeriodPredicate(at, "previous"),
		days: (at: ScalarExpression) =>
			and(
				gte(
					castDate(localDate(at, { timeZone: reportingTimeZone })),
					dateAdd(castDate(localDate(now(), { timeZone: reportingTimeZone })), -183, "day"),
				),
				lt(
					castDate(localDate(at, { timeZone: reportingTimeZone })),
					dateAdd(castDate(localDate(now(), { timeZone: reportingTimeZone })), 1, "day"),
				),
			),
	};
	const [currentWorkouts, currentSets] = rangeTotals(input.reference, input.current, "current");
	const [previousWorkouts, previousSets] = rangeTotals(input.reference, input.previous, "previous");
	const [dayWorkouts, daySets] = rangeBuckets(
		input.reference,
		{ bucket: "day", period: input.days, search: literal(""), timeZone: input.timeZone },
		"days",
	);
	return defineRecipe({
		parameters: args.schema,
		queries: {
			daySets,
			currentSets,
			dayWorkouts,
			previousSets,
			currentWorkouts,
			previousWorkouts,
			latestRecord: latestRecordQuery(input.reference, input.current),
		},
		map: (results) =>
			Result.succeed({
				latestRecord: results.latestRecord.items[0] ?? null,
				days: combineBuckets(results.dayWorkouts, results.daySets),
				current: combineTotals(results.currentWorkouts, results.currentSets),
				previous: combineTotals(results.previousWorkouts, results.previousSets),
			}),
	});
};
export type WorkoutComparison = WorkoutListItem["comparisons"]["items"][number];
export type WorkoutSummary = Recipe.Success<ReturnType<typeof workoutSummaryRecipe>>;
export type WorkoutPeriodTotals = Recipe.Success<ReturnType<typeof workoutWeeksRecipe>>[number];
export type WorkoutListItem = Recipe.Success<
	ReturnType<typeof workoutCardsRecipe>
>["items"][number];
export type WorkoutExerciseTargets = Recipe.Success<
	ReturnType<typeof workoutExerciseTargetsRecipe>
>["items"][number];
