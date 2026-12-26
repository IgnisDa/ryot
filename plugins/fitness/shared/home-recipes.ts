import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	castDate,
	castText,
	coalesce,
	column,
	conditional,
	countAll,
	defineRecipe,
	descending,
	entityIdentitySelection,
	entitySchemaPredicate,
	eq,
	exists,
	first,
	groupAscending,
	join,
	jsonArrayCount,
	jsonArrayExists,
	jsonElementsJoin,
	jsonPath,
	literal,
	not,
	NullableNumber,
	parameters,
	property,
	propertyDate,
	propertyJson,
	propertyNumber,
	propertyText,
	type Recipe,
	relationshipSchemaPredicate,
	reportingParameterFields,
	reportingSincePredicate,
	schemaOwnerPredicate,
	selectedAggregate,
	selectedField,
	selectedInclude,
	selectedMeasure,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { compareCodeUnits, type PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import { projectionProperty } from "./entity-selections";
import { exerciseKindSchema } from "./exercise-kinds";
import { PersonalBestSchema } from "./workout-records";
import { muscleRoleSetWeight, occurrenceSets } from "./workout-taxonomy-recipes";

type Reference = PluginIdentityReference;

const nullableString = Schema.NullOr(Schema.String);
const templateSlug = "workout-to-workout-template";
const MUSCLE_TARGET_LIMIT = 100;
export const muscleActivityRecipe = (input: { readonly reference: Reference }) => {
	const inputParameters = parameters({ fields: reportingParameterFields });
	const target = table("entity", "muscleTarget");
	const link = table("event", "muscleOccurrence");
	const element = jsonElementsJoin("inner", "muscleTargetElement", propertyJson(link, "targets"));
	const set = table("event", "muscleSet");
	const startedAt = column(link, "occurredAt");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ targets, activity }) => {
			const trained = new Map(activity.items.map((item) => [item.id, item]));
			return Result.succeed(
				targets.items
					.map((item) => ({
						...item,
						weeklySets: trained.get(item.id)?.weeklySets ?? 0,
						lastTrainedAt: trained.get(item.id)?.lastTrainedAt ?? null,
					}))
					.sort(
						(left, right) =>
							compareCodeUnits(left.lastTrainedAt ?? "", right.lastTrainedAt ?? "") ||
							left.weeklySets - right.weeklySets,
					),
			);
		},
		queries: {
			targets: selectedRows(target, {
				limit: MUSCLE_TARGET_LIMIT,
				where: entitySchemaPredicate(target, "exercise-target", input.reference),
				orderBy: [ascending(column(target, "name")), ascending(column(target, "id"))],
				selection: {
					id: selectedField(column(target, "id"), Schema.String),
					name: selectedField(column(target, "name"), Schema.String),
				},
			}),
			activity: selectedAggregate(link, {
				limit: 1000,
				orderBy: [groupAscending("id")],
				joins: [element, join("inner", set, occurrenceSets(set, link))],
				groupBy: {
					id: selectedField(
						castText(jsonPath(column(element, "value"), "entityId")),
						Schema.String,
					),
				},
				where: and(
					schemaOwnerPredicate(link, "eventSchemaPluginId", input.reference),
					eq(column(link, "eventSchemaSlug"), literal("workout-exercise")),
				),
				measures: {
					lastTrainedAt: selectedMeasure({ expr: startedAt, function: "maximum" }, nullableString),
					weeklySets: selectedMeasure(
						{
							function: "sum",
							expr: conditional(
								reportingSincePredicate(startedAt),
								muscleRoleSetWeight(castText(jsonPath(column(element, "value"), "role"))),
								literal(0),
							),
						},
						NullableNumber,
					),
				},
			}),
		},
	});
};
const recentPersonalBestSelection = (
	set: Parameters<typeof column>[0],
	exercise: Parameters<typeof column>[0],
) => ({
	id: selectedField(column(set, "id"), Schema.String),
	exerciseId: selectedField(column(exercise, "id"), Schema.String),
	reps: selectedField(propertyNumber(set, "reps"), NullableNumber),
	occurredAt: selectedField(column(set, "occurredAt"), Schema.String),
	exerciseName: selectedField(column(exercise, "name"), Schema.String),
	weight: selectedField(propertyNumber(set, "weight"), NullableNumber),
	duration: selectedField(propertyNumber(set, "duration"), NullableNumber),
	distance: selectedField(propertyNumber(set, "distance"), NullableNumber),
	exerciseKind: selectedField(propertyText(set, "exerciseKind"), exerciseKindSchema),
	personalBests: selectedField(
		projectionProperty(set, "personalBests"),
		Schema.Array(PersonalBestSchema),
	),
});
export const recentPersonalBestsRecipe = (input: { readonly reference: Reference }) => {
	const inputParameters = parameters({ fields: reportingParameterFields });
	const set = table("event", "recordSet");
	const exercise = table("entity", "recordExercise");
	const countedSet = table("event", "recordCountSet");
	const withRecords = (source: Parameters<typeof column>[0]) =>
		and(
			schemaOwnerPredicate(source, "eventSchemaPluginId", input.reference),
			eq(column(source, "eventSchemaSlug"), literal("workout-set")),
			jsonArrayExists(projectionProperty(source, "personalBests")),
		);
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ recent, recentCount }) =>
			Result.succeed({ items: recent.items, recentCount: recentCount.count }),
		queries: {
			recentCount: selectedAggregate(countedSet, {
				measures: { count: countAll },
				where: and(
					withRecords(countedSet),
					reportingSincePredicate(column(countedSet, "occurredAt")),
				),
			}),
			recent: selectedRows(set, {
				limit: 100,
				where: withRecords(set),
				selection: recentPersonalBestSelection(set, exercise),
				orderBy: [descending(column(set, "occurredAt")), descending(column(set, "id"))],
				joins: [join("inner", exercise, eq(column(set, "entityId"), column(exercise, "id")))],
			}),
		},
	});
};
const epoch = castDate(literal("1970-01-01T00:00:00.000Z"));
const linkedTo = (link: Parameters<typeof column>[0], workout: Parameters<typeof column>[0]) => [
	join("inner", workout, eq(column(link, "sourceEntityId"), column(workout, "id"))),
];

const TemplateExercisesSchema = Schema.Array(Schema.Struct({ exerciseId: Schema.String }));
export const homeTemplatesRecipe = (input: { readonly reference: Reference }) => {
	const template = table("entity", "homeTemplate");
	const lastLink = table("relationship", "homeLastLink");
	const lastWorkout = table("entity", "homeLastWorkout");
	const latest = table("relationship", "homeLatestLink");
	const latestWorkout = table("entity", "homeLatestWorkout");
	const linkWhere = (link: Parameters<typeof column>[0], workout: Parameters<typeof column>[0]) =>
		and(
			relationshipSchemaPredicate(link, templateSlug, input.reference),
			entitySchemaPredicate(workout, "workout", input.reference),
			eq(column(link, "targetEntityId"), column(template, "id")),
		);
	return defineRecipe({
		map: ({ templates }) =>
			Result.succeed(
				templates.items.map(({ exercises, lastWorkout: workouts, ...item }) => ({
					...item,
					lastWorkout: workouts.items[0] ?? null,
					exerciseIds: (exercises ?? []).map(({ exerciseId }) => exerciseId),
				})),
			),
		queries: {
			templates: selectedRows(template, {
				limit: 100,
				where: entitySchemaPredicate(template, "workout-template", input.reference),
				selection: {
					...entityIdentitySelection(template),
					exerciseCount: selectedField(
						jsonArrayCount(property(template, "exercises")),
						Schema.Finite,
					),
					exercises: selectedField(
						propertyJson(template, "exercises"),
						Schema.NullOr(TemplateExercisesSchema),
					),
				},
				orderBy: [
					ascending(
						coalesce(
							first(latest, {
								joins: linkedTo(latest, latestWorkout),
								where: linkWhere(latest, latestWorkout),
								select: propertyDate(latestWorkout, "startedAt"),
								orderBy: [descending(propertyDate(latestWorkout, "startedAt"))],
							}),
							epoch,
						),
					),
					ascending(column(template, "name")),
					ascending(column(template, "id")),
				],
				include: {
					lastWorkout: selectedInclude(lastLink, {
						limit: 1,
						joins: linkedTo(lastLink, lastWorkout),
						where: linkWhere(lastLink, lastWorkout),
						orderBy: [
							descending(propertyDate(lastWorkout, "startedAt")),
							descending(column(lastWorkout, "id")),
						],
						selection: {
							endedAt: selectedField(propertyDate(lastWorkout, "endedAt"), nullableString),
							startedAt: selectedField(propertyDate(lastWorkout, "startedAt"), nullableString),
							activeDuration: selectedField(
								propertyNumber(lastWorkout, "activeDuration"),
								NullableNumber,
							),
						},
					}),
				},
			}),
		},
	});
};

const START_CHOICES = 4;
/** What a workout can start from: templates and workouts without one, each latest done first. */
export const startChoicesRecipe = (input: { readonly reference: Reference }) => {
	const template = table("entity", "startTemplate");
	const templateLink = table("relationship", "startTemplateLink");
	const templateWorkout = table("entity", "startTemplateWorkout");
	const workout = table("entity", "startWorkout");
	const workoutLink = table("relationship", "startWorkoutLink");
	const lastDone = first(templateLink, {
		joins: linkedTo(templateLink, templateWorkout),
		select: propertyDate(templateWorkout, "startedAt"),
		orderBy: [descending(propertyDate(templateWorkout, "startedAt"))],
		where: and(
			relationshipSchemaPredicate(templateLink, templateSlug, input.reference),
			entitySchemaPredicate(templateWorkout, "workout", input.reference),
			eq(column(templateLink, "targetEntityId"), column(template, "id")),
		),
	});
	return defineRecipe({
		map: ({ workouts, templates }) =>
			Result.succeed({ workouts: workouts.items, templates: templates.items }),
		queries: {
			templates: selectedRows(template, {
				limit: START_CHOICES,
				where: entitySchemaPredicate(template, "workout-template", input.reference),
				orderBy: [
					descending(coalesce(lastDone, epoch)),
					ascending(column(template, "name")),
					ascending(column(template, "id")),
				],
				selection: {
					lastDoneAt: selectedField(lastDone, nullableString),
					id: selectedField(column(template, "id"), Schema.String),
					name: selectedField(column(template, "name"), Schema.String),
					exerciseCount: selectedField(
						jsonArrayCount(property(template, "exercises")),
						Schema.Finite,
					),
				},
			}),
			workouts: selectedRows(workout, {
				limit: START_CHOICES * 2,
				orderBy: [descending(propertyDate(workout, "startedAt")), ascending(column(workout, "id"))],
				selection: {
					id: selectedField(column(workout, "id"), Schema.String),
					name: selectedField(column(workout, "name"), Schema.String),
					lastDoneAt: selectedField(propertyDate(workout, "startedAt"), nullableString),
				},
				where: and(
					entitySchemaPredicate(workout, "workout", input.reference),
					not(
						exists(workoutLink, {
							where: and(
								relationshipSchemaPredicate(workoutLink, templateSlug, input.reference),
								eq(column(workoutLink, "sourceEntityId"), column(workout, "id")),
							),
						}),
					),
				),
			}),
		},
	});
};
export type StartChoices = Recipe.Success<ReturnType<typeof startChoicesRecipe>>;
export type HomeTemplate = Recipe.Success<ReturnType<typeof homeTemplatesRecipe>>[number];
export type MuscleActivity = Recipe.Success<ReturnType<typeof muscleActivityRecipe>>[number];
export type HomePersonalBest = Recipe.Success<
	ReturnType<typeof recentPersonalBestsRecipe>
>["items"][number];
