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
import type { PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import { workoutDatesSelection } from "./entity-selections";
import { catalogMessage } from "./messages.generated";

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
export type MeasurementEntryListResult = Recipe.Success<
	ReturnType<typeof measurementEntryListRecipe>
>;
