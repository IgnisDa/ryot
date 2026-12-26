import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import {
	and,
	ascending,
	collectionMembershipPredicate,
	column,
	contains,
	count,
	defineRecipe,
	descending,
	entitySchemaPredicate,
	eq,
	exists,
	first,
	inArray,
	join,
	literal,
	or,
	parameters,
	propertyJson,
	propertyText,
	type Recipe,
	relationshipSchemaPredicate,
	schemaOwnerPredicate,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import {
	EntityId,
	JsonValue,
	type PluginIdentityReference,
	staticChoices,
} from "@ryot-io/plugin-kit/schema";

import {
	exerciseForces,
	exerciseForceSchema,
	exerciseKinds,
	exerciseKindSchema,
	exerciseLevels,
	exerciseLevelSchema,
	exerciseMechanics,
	exerciseMechanicSchema,
} from "./exercise-kinds";
import { fitnessLibraryLinkExists } from "./library-recipes";
import { catalogMessage } from "./messages.generated";
import {
	effectiveTaxonomyLink,
	exerciseEquipmentInclude,
	exerciseTargetInclude,
} from "./taxonomy-recipes";
import { WorkoutEditorMediaSchema } from "./workout-set";

type Table = Parameters<typeof column>[0];
const rowLimit = 100;
export const membershipPropertiesSchema = Schema.Record(Schema.String, JsonValue);
export const WorkoutExercisePickerSortSchema = Schema.Literals([
	"name",
	"recently-added",
	"times-performed",
]);

export const WorkoutExercisePickerFiltersSchema = Schema.Struct({
	search: Schema.optional(Schema.String),
	ownOnly: Schema.optional(Schema.Boolean),
	exerciseIds: Schema.optional(Schema.Array(EntityId)),
	sort: Schema.optional(WorkoutExercisePickerSortSchema),
	targetIds: Schema.optional(Schema.Array(Schema.String)),
	kinds: Schema.optional(Schema.Array(exerciseKindSchema)),
	forces: Schema.optional(Schema.Array(exerciseForceSchema)),
	levels: Schema.optional(Schema.Array(exerciseLevelSchema)),
	equipmentIds: Schema.optional(Schema.Array(Schema.String)),
	collectionIds: Schema.optional(Schema.Array(Schema.String)),
	mechanics: Schema.optional(Schema.Array(exerciseMechanicSchema)),
});
const exerciseTaxonomyFilter = (
	exercise: Table,
	input: {
		readonly entitySlug: string;
		readonly entityAlias: string;
		readonly relationshipSlug: string;
		readonly relationshipAlias: string;
		readonly ids: Parameters<typeof inArray>[1];
	},
) => {
	const relationship = table("relationship", input.relationshipAlias);
	const entity = table("entity", input.entityAlias);
	return exists(relationship, {
		joins: [
			join("inner", entity, eq(column(relationship, "targetEntityId"), column(entity, "id"))),
		],
		where: and(
			eq(
				column(relationship, "relationshipSchemaPluginId"),
				column(exercise, "entitySchemaPluginId"),
			),
			eq(column(entity, "entitySchemaPluginId"), column(exercise, "entitySchemaPluginId")),
			effectiveTaxonomyLink(relationship),
			eq(column(relationship, "sourceEntityId"), column(exercise, "id")),
			eq(column(relationship, "relationshipSchemaSlug"), literal(input.relationshipSlug)),
			eq(column(entity, "entitySchemaSlug"), literal(input.entitySlug)),
			inArray(column(entity, "id"), input.ids),
		),
	});
};
const pickerArray = (label: LocalMessage, subject: string) => ({
	label,
	type: "array" as const,
	description: `Only include exercises selected by ${subject}`,
	items: {
		type: "string" as const,
		description: "Selected entity ID",
		label: catalogMessage("query-parameter.id"),
	},
});
const pickerParameters = parameters({
	fields: {
		targetIds: pickerArray(catalogMessage("query-parameter.muscles"), "Muscles"),
		exerciseIds: pickerArray(catalogMessage("query-parameter.exercises"), "Exercises"),
		equipmentIds: pickerArray(catalogMessage("query-parameter.equipment"), "Equipment"),
		collectionIds: pickerArray(catalogMessage("query-parameter.collections"), "Collections"),
		search: {
			type: "string",
			defaultValue: "",
			label: catalogMessage("query-parameter.search"),
			description: "Exercise name contains this text",
		},
		forces: {
			type: "enum-array",
			description: "Exercise forces",
			choices: staticChoices(exerciseForces),
			label: catalogMessage("query-parameter.forces"),
		},
		kinds: {
			type: "enum-array",
			choices: staticChoices(exerciseKinds),
			description: "Exercise measurement kinds",
			label: catalogMessage("query-parameter.kinds"),
		},
		levels: {
			type: "enum-array",
			choices: staticChoices(exerciseLevels),
			description: "Exercise experience levels",
			label: catalogMessage("query-parameter.levels"),
		},
		mechanics: {
			type: "enum-array",
			description: "Exercise mechanics",
			choices: staticChoices(exerciseMechanics),
			label: catalogMessage("query-parameter.mechanics"),
		},
		ownOnly: {
			type: "boolean",
			label: catalogMessage("query-parameter.own-only"),
			description:
				"Leave out exercises of the free library that are not in the person's own library",
		},
		sort: {
			type: "enum",
			defaultValue: "times-performed",
			description: "Exercise picker ordering",
			label: catalogMessage("query-parameter.order"),
			choices: {
				kind: "static",
				values: [{ value: "name" }, { value: "recently-added" }, { value: "times-performed" }],
			},
		},
	},
});
const exercisePickerWhere = (reference: PluginIdentityReference, exercise: Table) => {
	const membership = table("relationship", "pickerCollectionMembership");
	return and(
		entitySchemaPredicate(exercise, "exercise", reference),
		or(
			eq(column(exercise, "ownership"), literal("global")),
			fitnessLibraryLinkExists(exercise, "pickerSavedLibrary"),
		),
		pickerParameters.whenSet("ownOnly", fitnessLibraryLinkExists(exercise, "pickerLibrary")),
		contains(column(exercise, "name"), pickerParameters.value("search")),
		pickerParameters.whenSet(
			"exerciseIds",
			inArray(column(exercise, "id"), pickerParameters.list("exerciseIds")),
		),
		pickerParameters.whenSet(
			"kinds",
			inArray(propertyText(exercise, "kind"), pickerParameters.list("kinds")),
		),
		pickerParameters.whenSet(
			"forces",
			inArray(propertyText(exercise, "force"), pickerParameters.list("forces")),
		),
		pickerParameters.whenSet(
			"levels",
			inArray(propertyText(exercise, "level"), pickerParameters.list("levels")),
		),
		pickerParameters.whenSet(
			"mechanics",
			inArray(propertyText(exercise, "mechanic"), pickerParameters.list("mechanics")),
		),
		pickerParameters.whenSet(
			"targetIds",
			exerciseTaxonomyFilter(exercise, {
				entityAlias: "pickerTarget",
				entitySlug: "exercise-target",
				relationshipSlug: "exercise-targets",
				ids: pickerParameters.list("targetIds"),
				relationshipAlias: "pickerTargetRelationship",
			}),
		),
		pickerParameters.whenSet(
			"equipmentIds",
			exerciseTaxonomyFilter(exercise, {
				entityAlias: "pickerEquipment",
				entitySlug: "exercise-equipment",
				ids: pickerParameters.list("equipmentIds"),
				relationshipSlug: "exercise-uses-equipment",
				relationshipAlias: "pickerEquipmentRelationship",
			}),
		),
		pickerParameters.whenSet(
			"collectionIds",
			exists(membership, {
				where: and(
					collectionMembershipPredicate(membership, { member: column(exercise, "id") }),
					inArray(column(membership, "targetEntityId"), pickerParameters.list("collectionIds")),
				),
			}),
		),
	);
};

export const membershipField = (
	exercise: Table,
	reference: PluginIdentityReference,
	field: "createdAt" | "properties",
) => {
	const relationship = table("relationship", "pickerMembershipRelationship");
	const library = table("entity", "pickerMembershipLibrary");
	return first(relationship, {
		select: column(relationship, field),
		orderBy: [ascending(column(relationship, "id"))],
		joins: [
			join("inner", library, eq(column(relationship, "targetEntityId"), column(library, "id"))),
		],
		where: and(
			eq(column(relationship, "ownership"), literal("own")),
			relationshipSchemaPredicate(relationship, "in-fitness-library", reference),
			eq(column(relationship, "sourceEntityId"), column(exercise, "id")),
			entitySchemaPredicate(library, "fitness-library", reference),
		),
	});
};

const workoutSetCount = (exercise: Table, reference: PluginIdentityReference) => {
	const workoutSet = table("event", "pickerWorkoutSetCount");
	return count(workoutSet, {
		where: and(
			schemaOwnerPredicate(workoutSet, "eventSchemaPluginId", reference),
			eq(column(workoutSet, "entityId"), column(exercise, "id")),
			eq(column(workoutSet, "eventSchemaSlug"), literal("workout-set")),
		),
	});
};
export const workoutExercisePickerRecipe = (input: {
	readonly reference: PluginIdentityReference;
}) => {
	const exercise = table("entity", "pickerExercise");
	const orderBy = pickerParameters.choice("sort", {
		name: [ascending(column(exercise, "name")), ascending(column(exercise, "id"))],
		"recently-added": [
			descending(membershipField(exercise, input.reference, "createdAt")),
			ascending(column(exercise, "name")),
			ascending(column(exercise, "id")),
		],
		"times-performed": [
			descending(workoutSetCount(exercise, input.reference)),
			descending(membershipField(exercise, input.reference, "createdAt")),
			ascending(column(exercise, "name")),
			ascending(column(exercise, "id")),
		],
	});
	return defineRecipe({
		parameters: pickerParameters.schema,
		map: ({ exercises }) => Result.succeed(exercises),
		queries: {
			exercises: selectedRows(exercise, {
				orderBy,
				limit: rowLimit,
				where: exercisePickerWhere(input.reference, exercise),
				include: {
					targets: exerciseTargetInclude(exercise),
					equipment: exerciseEquipmentInclude(exercise),
				},
				selection: {
					id: selectedField(column(exercise, "id"), EntityId),
					name: selectedField(column(exercise, "name"), Schema.String),
					kind: selectedField(propertyText(exercise, "kind"), Schema.NullOr(exerciseKindSchema)),
					images: selectedField(
						propertyJson(exercise, "images"),
						Schema.NullOr(WorkoutEditorMediaSchema),
					),
					videos: selectedField(
						propertyJson(exercise, "videos"),
						Schema.NullOr(WorkoutEditorMediaSchema),
					),
					instructions: selectedField(
						propertyJson(exercise, "instructions"),
						Schema.NullOr(Schema.Array(Schema.String)),
					),
					membershipProperties: selectedField(
						membershipField(exercise, input.reference, "properties"),
						Schema.NullOr(membershipPropertiesSchema),
					),
				},
			}),
		},
	});
};
export const workoutExerciseCollectionOptionsRecipe = (() => {
	const collection = table("entity", "pickerCollectionOption");
	return defineRecipe({
		map: ({ collections }) => Result.succeed(collections),
		queries: {
			collections: selectedRows(collection, {
				limit: rowLimit,
				where: entitySchemaPredicate(collection, "collection", { kind: "kernel" }),
				orderBy: [ascending(column(collection, "name")), ascending(column(collection, "id"))],
				selection: {
					id: selectedField(column(collection, "id"), EntityId),
					name: selectedField(column(collection, "name"), Schema.String),
				},
			}),
		},
	});
})();
export type WorkoutExercisePickerResult = Recipe.Success<
	ReturnType<typeof workoutExercisePickerRecipe>
>;
