import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	castText,
	column,
	defineRecipe,
	descending,
	entityIdentitySelection,
	entitySchemaPredicate,
	eq,
	join,
	jsonElementsJoin,
	jsonPath,
	literal,
	parameters,
	property,
	propertyDate,
	propertyJson,
	propertyNumber,
	propertyText,
	type Recipe,
	selectedField,
	selectedInclude,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { JsonValue } from "@ryot-io/plugin-kit/schema";
import type { PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import { workoutDatesSelection } from "./entity-selections";
import { catalogMessage } from "./messages.generated";
import { exerciseEquipmentInclude } from "./taxonomy-recipes";

type Table = Parameters<typeof column>[0];
export const workoutSelection = (entity: Table) => ({
	...entityIdentitySelection(entity),
	...workoutDatesSelection(entity),
	comment: selectedField(propertyText(entity, "comment"), Schema.NullOr(Schema.String)),
	caloriesBurnt: selectedField(
		propertyNumber(entity, "caloriesBurnt"),
		Schema.NullOr(Schema.Finite),
	),
});

const workoutTemplateSelection = (entity: Table) => ({
	...entityIdentitySelection(entity),
	createdAt: selectedField(column(entity, "createdAt"), Schema.String),
	comment: selectedField(propertyText(entity, "comment"), Schema.NullOr(Schema.String)),
});

export const workoutTemplateInclude = (parent: Table, limit: number) => {
	const template = table("entity", "template");
	const relationship = table("relationship", "templateRelationship");
	return selectedInclude(relationship, {
		limit,
		selection: workoutTemplateSelection(template),
		orderBy: [ascending(column(template, "name"))],
		joins: [
			join("inner", template, eq(column(relationship, "targetEntityId"), column(template, "id"))),
		],
		where: and(
			eq(column(template, "entitySchemaPluginId"), column(parent, "entitySchemaPluginId")),
			eq(
				column(relationship, "relationshipSchemaPluginId"),
				column(parent, "entitySchemaPluginId"),
			),
			eq(column(relationship, "sourceEntityId"), column(parent, "id")),
			eq(column(relationship, "relationshipSchemaSlug"), literal("workout-to-workout-template")),
			eq(column(template, "entitySchemaSlug"), literal("workout-template")),
		),
	});
};

const workoutInclude = (parent: Table, limit: number) => {
	const workout = table("entity", "workout");
	const relationship = table("relationship", "workoutRelationship");
	return selectedInclude(relationship, {
		limit,
		selection: workoutSelection(workout),
		orderBy: [ascending(column(workout, "name"))],
		joins: [
			join("inner", workout, eq(column(relationship, "sourceEntityId"), column(workout, "id"))),
		],
		where: and(
			eq(column(workout, "entitySchemaPluginId"), column(parent, "entitySchemaPluginId")),
			eq(
				column(relationship, "relationshipSchemaPluginId"),
				column(parent, "entitySchemaPluginId"),
			),
			eq(column(relationship, "targetEntityId"), column(parent, "id")),
			eq(column(relationship, "relationshipSchemaSlug"), literal("workout-to-workout-template")),
			eq(column(workout, "entitySchemaSlug"), literal("workout")),
		),
	});
};
export const exerciseListRecipe = (input: { readonly reference: PluginIdentityReference }) => {
	const inputParameters = parameters({
		fields: {
			name: {
				type: "string",
				description: "name for this selection",
				label: catalogMessage("query-parameter.name"),
			},
			entityId: {
				type: "string",
				description: "entityId for this selection",
				label: catalogMessage("query-parameter.entity"),
			},
		},
	});
	const entity = table("entity", "entity");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ exercises }) =>
			Result.succeed({
				...exercises,
				items: exercises.items.map(({ equipment, ...exercise }) => ({
					...exercise,
					equipment: equipment.items,
				})),
			}),
		queries: {
			exercises: selectedRows(entity, {
				limit: 100,
				orderBy: [ascending(column(entity, "name"))],
				include: { equipment: exerciseEquipmentInclude(entity) },
				selection: {
					...entityIdentitySelection(entity),
					image: selectedField(property(entity, "images", 0), Schema.NullOr(JsonValue)),
					kind: selectedField(propertyText(entity, "kind"), Schema.NullOr(Schema.String)),
					level: selectedField(propertyText(entity, "level"), Schema.NullOr(Schema.String)),
				},
				where: and(
					entitySchemaPredicate(entity, "exercise", input.reference),
					inputParameters.whenSet(
						"entityId",
						eq(column(entity, "id"), inputParameters.value("entityId")),
					),
					inputParameters.whenSet(
						"name",
						eq(column(entity, "name"), inputParameters.value("name")),
					),
				),
			}),
		},
	});
};
export const measurementEntryListRecipe = (input: {
	readonly reference: PluginIdentityReference;
}) => {
	const entry = table("entity", "entry");
	return defineRecipe({
		map: ({ entries }) => Result.succeed(entries),
		queries: {
			entries: selectedRows(entry, {
				limit: 100,
				orderBy: [descending(propertyDate(entry, "occurredAt")), ascending(column(entry, "id"))],
				where: and(
					entitySchemaPredicate(entry, "measurement-entry", input.reference),
					eq(column(entry, "ownership"), literal("own")),
				),
				selection: {
					id: selectedField(column(entry, "id"), Schema.String),
					occurredAt: selectedField(propertyDate(entry, "occurredAt"), Schema.String),
					comment: selectedField(propertyText(entry, "comment"), Schema.NullOr(Schema.String)),
				},
			}),
		},
	});
};
export const templateExercisesRecipe = (input: { readonly reference: PluginIdentityReference }) => {
	const inputParameters = parameters({
		fields: {
			templateId: {
				type: "string",
				validation: { required: true },
				description: "Workout template whose exercises to read",
				label: catalogMessage("entity-schema.workout-template.name"),
			},
		},
	});
	const template = table("entity", "template");
	const exercise = table("entity", "exercise");
	const planned = jsonElementsJoin("inner", "planned", propertyJson(template, "exercises"));
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ exercises }) => Result.succeed(exercises),
		queries: {
			exercises: selectedRows(template, {
				limit: 100,
				orderBy: [ascending(column(planned, "ordinal"))],
				selection: {
					id: selectedField(column(exercise, "id"), Schema.String),
					name: selectedField(column(exercise, "name"), Schema.String),
				},
				where: and(
					entitySchemaPredicate(template, "workout-template", input.reference),
					eq(column(template, "id"), inputParameters.value("templateId")),
				),
				joins: [
					planned,
					join(
						"inner",
						exercise,
						eq(column(exercise, "id"), castText(jsonPath(column(planned, "value"), "exerciseId"))),
					),
				],
			}),
		},
	});
};
export const workoutTemplateListRecipe = (input: {
	readonly reference: PluginIdentityReference;
}) => {
	const inputParameters = parameters({
		fields: {
			entityId: {
				type: "string",
				description: "entityId for this selection",
				label: catalogMessage("query-parameter.entity"),
			},
		},
	});
	const entity = table("entity", "entity");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ workoutTemplates }) => Result.succeed(workoutTemplates),
		queries: {
			workoutTemplates: selectedRows(entity, {
				limit: 100,
				selection: workoutTemplateSelection(entity),
				orderBy: [descending(column(entity, "createdAt"))],
				where: and(
					entitySchemaPredicate(entity, "workout-template", input.reference),
					inputParameters.whenSet(
						"entityId",
						eq(column(entity, "id"), inputParameters.value("entityId")),
					),
				),
			}),
		},
	});
};
export const workoutDetailRecipe = (input: { readonly reference: PluginIdentityReference }) => {
	const inputParameters = parameters({
		fields: {
			entityId: {
				type: "string",
				validation: { required: true },
				description: "entityId for this selection",
				label: catalogMessage("query-parameter.entity"),
			},
		},
	});
	const entity = table("entity", "entity");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ workout }) => Result.succeed(workout ?? null),
		queries: {
			workout: selectedOptionalRow(entity, {
				selection: workoutSelection(entity),
				orderBy: [ascending(column(entity, "id"))],
				include: { template: workoutTemplateInclude(entity, 100) },
				where: and(
					entitySchemaPredicate(entity, "workout", input.reference),
					eq(column(entity, "id"), inputParameters.value("entityId")),
				),
			}),
		},
	});
};
export const workoutTemplateDetailRecipe = (input: {
	readonly reference: PluginIdentityReference;
}) => {
	const inputParameters = parameters({
		fields: {
			entityId: {
				type: "string",
				validation: { required: true },
				description: "entityId for this selection",
				label: catalogMessage("query-parameter.entity"),
			},
		},
	});
	const entity = table("entity", "entity");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ workoutTemplate }) => Result.succeed(workoutTemplate ?? null),
		queries: {
			workoutTemplate: selectedOptionalRow(entity, {
				orderBy: [ascending(column(entity, "id"))],
				selection: workoutTemplateSelection(entity),
				include: { workouts: workoutInclude(entity, 100) },
				where: and(
					entitySchemaPredicate(entity, "workout-template", input.reference),
					eq(column(entity, "id"), inputParameters.value("entityId")),
				),
			}),
		},
	});
};
export type MeasurementEntryListResult = Recipe.Success<
	ReturnType<typeof measurementEntryListRecipe>
>;
