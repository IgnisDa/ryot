import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	defineRecipe,
	entitySchemaPredicate,
	eq,
	inArray,
	literal,
	parameters,
	propertyJson,
	propertyNumber,
	type Recipe,
	relationshipSchemaPredicate,
	schemaOwnerPredicate,
	selectedField,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import {
	EntityId,
	EventId,
	JsonValue,
	type PluginIdentityReference,
} from "@ryot-io/plugin-kit/schema";

import { NonNegativeInt } from "./fitness-primitives";
import { catalogMessage } from "./messages.generated";
import { decodeWorkoutEditorJson, encodeWorkoutEditorJson } from "./workout-editor-codec";
import { WorkoutEditorMediaSchema, workoutSetEditableFields } from "./workout-set";
import { workoutSetOccurrenceJoin } from "./workout-taxonomy-recipes";

export const WORKOUT_EDITOR_PAGE_SIZE = 100;

export const WorkoutEditorPropertiesSchema = Schema.Record(Schema.String, JsonValue);
const WorkoutEditorEntitySchema = Schema.Struct({
	id: EntityId,
	name: Schema.String,
	updatedAt: Schema.String,
	properties: WorkoutEditorPropertiesSchema,
});
const WorkoutEditorEventSchema = Schema.Struct({
	id: EventId,
	entityId: EntityId,
	occurredAt: Schema.String,
	sessionEntityId: EntityId,
	exerciseOrder: NonNegativeInt,
	properties: WorkoutEditorPropertiesSchema,
});
export const WorkoutEditorBaselineSchema = Schema.Struct({
	entity: WorkoutEditorEntitySchema,
	sets: Schema.Array(WorkoutEditorEventSchema),
	scopeRevision: Schema.optional(NonNegativeInt),
});
export type WorkoutEditorEvent = typeof WorkoutEditorEventSchema.Type;
export type WorkoutEditorBaseline = typeof WorkoutEditorBaselineSchema.Type;
export const workoutEditorEntityRecipe = (input: {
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
			kind: {
				type: "enum",
				validation: { required: true },
				description: "kind for this selection",
				label: catalogMessage("query-parameter.kind"),
				choices: { kind: "static", values: [{ value: "workout" }, { value: "workout-template" }] },
			},
		},
	});
	const entity = table("entity", "editorEntity");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ entity: result }) => Result.succeed(result ?? null),
		queries: {
			entity: selectedOptionalRow(entity, {
				orderBy: [ascending(column(entity, "id"))],
				where: and(
					and(
						schemaOwnerPredicate(entity, "entitySchemaPluginId", input.reference),
						eq(column(entity, "entitySchemaSlug"), inputParameters.value("kind")),
					),
					eq(column(entity, "id"), inputParameters.value("entityId")),
				),
				selection: {
					id: selectedField(column(entity, "id"), EntityId),
					name: selectedField(column(entity, "name"), Schema.String),
					updatedAt: selectedField(column(entity, "updatedAt"), Schema.String),
					properties: selectedField(column(entity, "properties"), WorkoutEditorPropertiesSchema),
				},
			}),
		},
	});
};
export const workoutEditorSetsRecipe = (input: { readonly reference: PluginIdentityReference }) => {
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
	const event = table("event", "editorSet");
	const occurrence = table("event", "editorOccurrence");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ sets }) => Result.succeed(sets),
		queries: {
			sets: selectedRows(event, {
				limit: WORKOUT_EDITOR_PAGE_SIZE,
				orderBy: [ascending(column(event, "id"))],
				joins: [workoutSetOccurrenceJoin(event, occurrence)],
				where: and(
					schemaOwnerPredicate(event, "eventSchemaPluginId", input.reference),
					eq(column(event, "eventSchemaSlug"), literal("workout-set")),
					eq(column(event, "sessionEntityId"), inputParameters.value("workoutId")),
				),
				selection: {
					id: selectedField(column(event, "id"), EventId),
					entityId: selectedField(column(event, "entityId"), EntityId),
					occurredAt: selectedField(column(event, "occurredAt"), Schema.String),
					sessionEntityId: selectedField(column(event, "sessionEntityId"), EntityId),
					properties: selectedField(column(event, "properties"), WorkoutEditorPropertiesSchema),
					exerciseOrder: selectedField(propertyNumber(occurrence, "exerciseOrder"), NonNegativeInt),
				},
			}),
		},
	});
};
export const workoutEditorExercisesRecipe = (input: {
	readonly reference: PluginIdentityReference;
}) => {
	const inputParameters = parameters({
		fields: {
			exerciseIds: {
				type: "array",
				validation: { required: true },
				description: "Exercise Ids for this selection",
				label: catalogMessage("query-parameter.exercises"),
				items: {
					type: "string",
					description: "Selection value",
					label: catalogMessage("query-parameter.value"),
				},
			},
		},
	});
	const exercise = table("entity", "editorExercise");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ exercises }) => Result.succeed(exercises),
		queries: {
			exercises: selectedRows(exercise, {
				limit: WORKOUT_EDITOR_PAGE_SIZE,
				orderBy: [ascending(column(exercise, "id"))],
				where: and(
					entitySchemaPredicate(exercise, "exercise", input.reference),
					inArray(column(exercise, "id"), inputParameters.list("exerciseIds")),
				),
				selection: {
					id: selectedField(column(exercise, "id"), EntityId),
					name: selectedField(column(exercise, "name"), Schema.String),
					properties: selectedField(column(exercise, "properties"), WorkoutEditorPropertiesSchema),
					images: selectedField(
						propertyJson(exercise, "images"),
						Schema.NullOr(WorkoutEditorMediaSchema),
					),
					instructions: selectedField(
						propertyJson(exercise, "instructions"),
						Schema.NullOr(Schema.Array(Schema.String)),
					),
				},
			}),
		},
	});
};
export const workoutEditorEventIdentitiesRecipe = (input: {
	readonly reference: PluginIdentityReference;
}) => {
	const inputParameters = parameters({
		fields: {
			eventIds: {
				type: "array",
				validation: { required: true },
				description: "Event Ids for this selection",
				label: catalogMessage("query-parameter.events"),
				items: {
					type: "string",
					description: "Selection value",
					label: catalogMessage("query-parameter.value"),
				},
			},
		},
	});
	const event = table("event", "editorEventIdentity");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ identities }) => Result.succeed(identities),
		queries: {
			identities: selectedRows(event, {
				limit: WORKOUT_EDITOR_PAGE_SIZE,
				orderBy: [ascending(column(event, "id"))],
				where: and(
					schemaOwnerPredicate(event, "eventSchemaPluginId", input.reference),
					inArray(column(event, "id"), inputParameters.list("eventIds")),
				),
				selection: {
					id: selectedField(column(event, "id"), EventId),
					entityId: selectedField(column(event, "entityId"), EntityId),
					slug: selectedField(column(event, "eventSchemaSlug"), Schema.String),
					sessionEntityId: selectedField(column(event, "sessionEntityId"), Schema.NullOr(EntityId)),
				},
			}),
		},
	});
};
export const workoutEditorMembershipRecipe = (input: {
	readonly reference: PluginIdentityReference;
}) => {
	const inputParameters = parameters({
		fields: {
			exerciseId: {
				type: "string",
				validation: { required: true },
				description: "Exercise Id for this selection",
				label: catalogMessage("query-parameter.exercise"),
			},
		},
	});
	const link = table("relationship", "editorMembership");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ membership }) => Result.succeed(membership ?? null),
		queries: {
			membership: selectedOptionalRow(link, {
				orderBy: [ascending(column(link, "id"))],
				where: and(
					relationshipSchemaPredicate(link, "in-fitness-library", input.reference),
					eq(column(link, "ownership"), literal("own")),
					eq(column(link, "sourceEntityId"), inputParameters.value("exerciseId")),
				),
				selection: {
					id: selectedField(column(link, "id"), Schema.String),
					targetEntityId: selectedField(column(link, "targetEntityId"), EntityId),
					properties: selectedField(column(link, "properties"), WorkoutEditorPropertiesSchema),
				},
			}),
		},
	});
};
export const workoutEditorLinksRecipe = (input: {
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
	const link = table("relationship", "editorSourceLink");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ links }) => Result.succeed(links),
		queries: {
			links: selectedRows(link, {
				limit: WORKOUT_EDITOR_PAGE_SIZE,
				orderBy: [ascending(column(link, "id"))],
				selection: {
					id: selectedField(column(link, "id"), Schema.String),
					targetEntityId: selectedField(column(link, "targetEntityId"), EntityId),
					slug: selectedField(column(link, "relationshipSchemaSlug"), Schema.String),
				},
				where: and(
					schemaOwnerPredicate(link, "relationshipSchemaPluginId", input.reference),
					eq(column(link, "sourceEntityId"), inputParameters.value("workoutId")),
					inArray(column(link, "relationshipSchemaSlug"), [
						literal("workout-repeated-from"),
						literal("workout-to-workout-template"),
					]),
				),
			}),
		},
	});
};
const editableSetFields: ReadonlySet<string> = new Set(workoutSetEditableFields);
export const workoutEditableSetProperties = (properties: WorkoutEditorEvent["properties"]) =>
	Object.fromEntries(Object.entries(properties).filter(([key]) => editableSetFields.has(key)));

export const encodeWorkoutEditorBaseline = (baseline: WorkoutEditorBaseline) => {
	return encodeWorkoutEditorJson(
		JSON.stringify({
			...baseline,
			sets: baseline.sets.map((set) => ({
				...set,
				properties: workoutEditableSetProperties(set.properties),
			})),
		}),
	);
};

export const decodeWorkoutEditorBaseline = (value: unknown) => {
	const decoded = decodeWorkoutEditorJson(value);
	if (decoded._tag === "Failure") {
		return decoded;
	}
	return Schema.decodeResult(Schema.fromJsonString(WorkoutEditorBaselineSchema))(decoded.success);
};

export type WorkoutEditorExercise = Recipe.Success<
	ReturnType<typeof workoutEditorExercisesRecipe>
>["items"][number];
