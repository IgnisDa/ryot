import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	castText,
	column,
	conditional,
	count,
	defineRecipe,
	entitySchemaPredicate,
	eq,
	inArray,
	join,
	jsonArrayExists,
	jsonArrayFirst,
	jsonElement,
	jsonPath,
	literal,
	parameters,
	propertyJson,
	propertyNumber,
	propertyText,
	type Recipe,
	schemaOwnerPredicate,
	selectedField,
	selectedInclude,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { EntityId, EventId, type PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import { muscleSetWeight } from "./fitness-metrics";
import { catalogMessage } from "./messages.generated";
import { exerciseTargetRoleSchema } from "./taxonomy";
import { WorkoutExercisePropertiesSchema } from "./workout-taxonomy";

type Table = Parameters<typeof column>[0];
const targetIdentity = () => castText(jsonPath(jsonElement(), "entityId"));

export const occurrenceHasTaxonomy = (
	occurrence: Table,
	target: Table,
	kind: "targets" | "equipment",
) =>
	jsonArrayExists(
		propertyJson(occurrence, kind),
		eq(kind === "targets" ? targetIdentity() : castText(jsonElement()), column(target, "id")),
	);

export const recordedTargetRole = (occurrence: Table, target: Table) =>
	jsonArrayFirst(propertyJson(occurrence, "targets"), {
		orderBy: [ascending(targetIdentity())],
		where: eq(targetIdentity(), column(target, "id")),
		select: castText(jsonPath(jsonElement(), "role")),
	});

export const muscleRoleSetWeight = (role: Parameters<typeof eq>[0]) =>
	conditional(
		eq(role, literal("stabilizer")),
		literal(muscleSetWeight("stabilizer")),
		conditional(
			eq(role, literal("secondary")),
			literal(muscleSetWeight("secondary")),
			literal(muscleSetWeight("primary")),
		),
	);

export const occurrenceSets = (set: Table, occurrence: Table) =>
	and(
		eq(column(set, "eventSchemaPluginId"), column(occurrence, "eventSchemaPluginId")),
		eq(column(set, "eventSchemaSlug"), literal("workout-set")),
		eq(column(set, "entityId"), column(occurrence, "entityId")),
		eq(column(set, "sessionEntityId"), column(occurrence, "sessionEntityId")),
		eq(propertyNumber(set, "occurrenceKey"), propertyNumber(occurrence, "occurrenceKey")),
		eq(propertyText(set, "exerciseKind"), propertyText(occurrence, "exerciseKind")),
	);
export const workoutSetOccurrenceJoin = (set: Table, occurrence: Table) =>
	join(
		"inner",
		occurrence,
		and(
			eq(column(occurrence, "eventSchemaSlug"), literal("workout-exercise")),
			occurrenceSets(set, occurrence),
		),
	);

export const workoutOccurrencesRecipe = (input: {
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
	const occurrence = table("event", "workoutOccurrence");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ occurrences }) => Result.succeed(occurrences),
		queries: {
			occurrences: selectedRows(occurrence, {
				limit: 100,
				orderBy: [ascending(column(occurrence, "id"))],
				where: and(
					schemaOwnerPredicate(occurrence, "eventSchemaPluginId", input.reference),
					eq(column(occurrence, "eventSchemaSlug"), literal("workout-exercise")),
					eq(column(occurrence, "sessionEntityId"), inputParameters.value("workoutId")),
				),
				selection: {
					id: selectedField(column(occurrence, "id"), EventId),
					entityId: selectedField(column(occurrence, "entityId"), EntityId),
					occurredAt: selectedField(column(occurrence, "occurredAt"), Schema.String),
					sessionEntityId: selectedField(column(occurrence, "sessionEntityId"), EntityId),
					properties: selectedField(
						column(occurrence, "properties"),
						WorkoutExercisePropertiesSchema,
					),
				},
			}),
		},
	});
};

export const workoutCompletionRecipe = (input: { readonly reference: PluginIdentityReference }) => {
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
	const completion = table("event", "workoutCompletion");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ completion: row }) => Result.succeed(row),
		queries: {
			completion: selectedOptionalRow(completion, {
				where: and(
					schemaOwnerPredicate(completion, "eventSchemaPluginId", input.reference),
					eq(column(completion, "eventSchemaSlug"), literal("workout-completed")),
					eq(column(completion, "entityId"), inputParameters.value("workoutId")),
				),
				selection: {
					id: selectedField(column(completion, "id"), EventId),
					entityId: selectedField(column(completion, "entityId"), EntityId),
					occurredAt: selectedField(column(completion, "occurredAt"), Schema.String),
					sessionEntityId: selectedField(
						column(completion, "sessionEntityId"),
						Schema.NullOr(EntityId),
					),
					properties: selectedField(
						column(completion, "properties"),
						Schema.Struct({ workoutName: Schema.String }),
					),
				},
			}),
		},
	});
};

export const workoutTaxonomyRecipe = (input: { readonly reference: PluginIdentityReference }) => {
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
	const occurrence = table("event", "recordedWorkoutOccurrence");
	const set = table("event", "recordedWorkoutSet");
	const target = table("entity", "recordedTarget");
	const equipment = table("entity", "recordedEquipment");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ taxonomy }) => Result.succeed(taxonomy),
		queries: {
			taxonomy: selectedRows(occurrence, {
				limit: 100,
				orderBy: [ascending(column(occurrence, "id"))],
				where: and(
					schemaOwnerPredicate(occurrence, "eventSchemaPluginId", input.reference),
					eq(column(occurrence, "eventSchemaSlug"), literal("workout-exercise")),
					inArray(column(occurrence, "sessionEntityId"), inputParameters.list("workoutIds")),
				),
				selection: {
					id: selectedField(column(occurrence, "id"), Schema.String),
					exerciseId: selectedField(column(occurrence, "entityId"), Schema.String),
					workoutId: selectedField(column(occurrence, "sessionEntityId"), Schema.String),
					exerciseOrder: selectedField(propertyNumber(occurrence, "exerciseOrder"), Schema.Finite),
					setCount: selectedField(
						count(set, { where: occurrenceSets(set, occurrence) }),
						Schema.Finite,
					),
				},
				include: {
					equipment: selectedInclude(equipment, {
						limit: 100,
						orderBy: [ascending(column(equipment, "id"))],
						selection: {
							id: selectedField(column(equipment, "id"), Schema.String),
							name: selectedField(column(equipment, "name"), Schema.String),
						},
						where: and(
							entitySchemaPredicate(equipment, "exercise-equipment", input.reference),
							occurrenceHasTaxonomy(occurrence, equipment, "equipment"),
						),
					}),
					targets: selectedInclude(target, {
						limit: 100,
						orderBy: [ascending(column(target, "id"))],
						where: and(
							entitySchemaPredicate(target, "exercise-target", input.reference),
							occurrenceHasTaxonomy(occurrence, target, "targets"),
						),
						selection: {
							id: selectedField(column(target, "id"), Schema.String),
							name: selectedField(column(target, "name"), Schema.String),
							role: selectedField(
								recordedTargetRole(occurrence, target),
								Schema.NullOr(exerciseTargetRoleSchema),
							),
						},
					}),
				},
			}),
		},
	});
};
export type WorkoutTaxonomy = Recipe.Success<
	ReturnType<typeof workoutTaxonomyRecipe>
>["items"][number];
