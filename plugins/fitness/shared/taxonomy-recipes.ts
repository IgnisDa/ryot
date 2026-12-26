import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	defineRecipe,
	entitySchemaPredicate,
	eq,
	exists,
	gt,
	inArray,
	join,
	literal,
	not,
	or,
	parameters,
	pluginId,
	propertyText,
	RowOwnership,
	selectedField,
	selectedInclude,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { EntityId, type PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import { catalogMessage } from "./messages.generated";
import { exerciseTargetKindSchema, exerciseTargetRoleSchema } from "./taxonomy";

type Table = Parameters<typeof column>[0];
export const effectiveTaxonomyLink = (relationship: Table) => {
	const shared = table("relationship", "sharedTaxonomyRelationship");
	return or(
		eq(column(relationship, "ownership"), literal("global")),
		not(
			exists(shared, {
				where: and(
					eq(
						column(shared, "relationshipSchemaPluginId"),
						column(relationship, "relationshipSchemaPluginId"),
					),
					eq(column(shared, "ownership"), literal("global")),
					eq(column(shared, "sourceEntityId"), column(relationship, "sourceEntityId")),
					eq(column(shared, "targetEntityId"), column(relationship, "targetEntityId")),
					eq(
						column(shared, "relationshipSchemaSlug"),
						column(relationship, "relationshipSchemaSlug"),
					),
				),
			}),
		),
	);
};

const exerciseLinkSlugs = {
	target: { entity: "exercise-target", relationship: "exercise-targets" },
	equipment: { entity: "exercise-equipment", relationship: "exercise-uses-equipment" },
} as const;

const exerciseLink = (
	kind: keyof typeof exerciseLinkSlugs,
	relationship: Table,
	linked: Table,
	exerciseId: Parameters<typeof eq>[1],
	owner: Parameters<typeof eq>[1],
) => ({
	joins: [join("inner", linked, eq(column(relationship, "targetEntityId"), column(linked, "id")))],
	where: and(
		eq(column(relationship, "relationshipSchemaPluginId"), owner),
		eq(column(linked, "entitySchemaPluginId"), owner),
		effectiveTaxonomyLink(relationship),
		eq(column(relationship, "sourceEntityId"), exerciseId),
		eq(
			column(relationship, "relationshipSchemaSlug"),
			literal(exerciseLinkSlugs[kind].relationship),
		),
		eq(column(linked, "entitySchemaSlug"), literal(exerciseLinkSlugs[kind].entity)),
	),
});

/** Links an exercise read carries inline; a workout freezes the rest from paged reads. */
const EXERCISE_LINK_INCLUDE_LIMIT = 100;

const exerciseTargetLink = (exercise: Table, relationship: Table, target: Table) =>
	exerciseLink(
		"target",
		relationship,
		target,
		column(exercise, "id"),
		column(exercise, "entitySchemaPluginId"),
	);

export const exerciseTargetInclude = (exercise: Table) => {
	const relationship = table("relationship", "exerciseTargetRelationship");
	const target = table("entity", "exerciseTarget");
	return selectedInclude(relationship, {
		limit: EXERCISE_LINK_INCLUDE_LIMIT,
		...exerciseTargetLink(exercise, relationship, target),
		orderBy: [ascending(column(target, "name")), ascending(column(relationship, "id"))],
		selection: {
			id: selectedField(column(target, "id"), Schema.String),
			name: selectedField(column(target, "name"), Schema.String),
			role: selectedField(
				propertyText(relationship, "role"),
				Schema.NullOr(exerciseTargetRoleSchema),
			),
		},
	});
};

/** The few muscles an exercise mainly works, by name. */
export const exercisePrimaryTargetInclude = (exercise: Table) => {
	const relationship = table("relationship", "primaryTargetRelationship");
	const target = table("entity", "primaryTarget");
	const { joins, where } = exerciseTargetLink(exercise, relationship, target);
	return selectedInclude(relationship, {
		joins,
		limit: 3,
		selection: { name: selectedField(column(target, "name"), Schema.String) },
		where: and(where, eq(propertyText(relationship, "role"), literal("primary"))),
		orderBy: [ascending(column(target, "name")), ascending(column(relationship, "id"))],
	});
};

export const exerciseEquipmentInclude = (exercise: Table) => {
	const relationship = table("relationship", "exerciseEquipmentRelationship");
	const equipment = table("entity", "exerciseEquipment");
	return selectedInclude(relationship, {
		limit: EXERCISE_LINK_INCLUDE_LIMIT,
		...exerciseLink(
			"equipment",
			relationship,
			equipment,
			column(exercise, "id"),
			column(exercise, "entitySchemaPluginId"),
		),
		orderBy: [ascending(column(equipment, "name")), ascending(column(relationship, "id"))],
		selection: {
			id: selectedField(column(equipment, "id"), Schema.String),
			name: selectedField(column(equipment, "name"), Schema.String),
		},
	});
};
export const targetListRecipe = (input: { readonly reference: PluginIdentityReference }) => {
	const inputParameters = parameters({
		fields: {
			name: {
				type: "string",
				description: "name for this selection",
				label: catalogMessage("query-parameter.name"),
			},
		},
	});
	const target = table("entity", "exerciseTarget");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ targets }) => Result.succeed(targets),
		queries: {
			targets: selectedRows(target, {
				limit: 100,
				orderBy: [ascending(column(target, "name"))],
				where: and(
					entitySchemaPredicate(target, "exercise-target", input.reference),
					inputParameters.whenSet(
						"name",
						eq(column(target, "name"), inputParameters.value("name")),
					),
				),
				selection: {
					id: selectedField(column(target, "id"), EntityId),
					name: selectedField(column(target, "name"), Schema.String),
					ownership: selectedField(column(target, "ownership"), RowOwnership),
					kind: selectedField(propertyText(target, "kind"), exerciseTargetKindSchema),
				},
			}),
		},
	});
};
export const equipmentListRecipe = (input: { readonly reference: PluginIdentityReference }) => {
	const inputParameters = parameters({
		fields: {
			name: {
				type: "string",
				description: "name for this selection",
				label: catalogMessage("query-parameter.name"),
			},
		},
	});
	const equipmentTable = table("entity", "exerciseEquipment");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ equipment }) => Result.succeed(equipment),
		queries: {
			equipment: selectedRows(equipmentTable, {
				limit: 100,
				orderBy: [ascending(column(equipmentTable, "name"))],
				where: and(
					entitySchemaPredicate(equipmentTable, "exercise-equipment", input.reference),
					inputParameters.whenSet(
						"name",
						eq(column(equipmentTable, "name"), inputParameters.value("name")),
					),
				),
				selection: {
					id: selectedField(column(equipmentTable, "id"), EntityId),
					name: selectedField(column(equipmentTable, "name"), Schema.String),
					ownership: selectedField(column(equipmentTable, "ownership"), RowOwnership),
				},
			}),
		},
	});
};
export const exerciseTargetsRecipe = (input: { readonly reference: PluginIdentityReference }) => {
	const inputParameters = parameters({
		fields: {
			exerciseId: {
				type: "string",
				validation: { required: true },
				description: "exerciseId for this selection",
				label: catalogMessage("query-parameter.exercise"),
			},
		},
	});
	const relationship = table("relationship", "exerciseTargetRelationship");
	const target = table("entity", "exerciseTarget");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ targets }) => Result.succeed(targets),
		queries: {
			targets: selectedRows(relationship, {
				limit: 100,
				orderBy: [ascending(column(target, "name")), ascending(column(relationship, "id"))],
				...exerciseLink(
					"target",
					relationship,
					target,
					inputParameters.value("exerciseId"),
					pluginId(input.reference),
				),
				selection: {
					id: selectedField(column(target, "id"), EntityId),
					name: selectedField(column(target, "name"), Schema.String),
					relationshipId: selectedField(column(relationship, "id"), Schema.String),
					ownership: selectedField(column(relationship, "ownership"), RowOwnership),
					kind: selectedField(propertyText(target, "kind"), exerciseTargetKindSchema),
					role: selectedField(
						propertyText(relationship, "role"),
						Schema.NullOr(exerciseTargetRoleSchema),
					),
				},
			}),
		},
	});
};
export const exerciseEquipmentRecipe = (input: { readonly reference: PluginIdentityReference }) => {
	const inputParameters = parameters({
		fields: {
			exerciseId: {
				type: "string",
				validation: { required: true },
				description: "exerciseId for this selection",
				label: catalogMessage("query-parameter.exercise"),
			},
		},
	});
	const relationship = table("relationship", "exerciseEquipmentRelationship");
	const equipmentTable = table("entity", "exerciseEquipment");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ equipment }) => Result.succeed(equipment),
		queries: {
			equipment: selectedRows(relationship, {
				limit: 100,
				orderBy: [ascending(column(equipmentTable, "name")), ascending(column(relationship, "id"))],
				...exerciseLink(
					"equipment",
					relationship,
					equipmentTable,
					inputParameters.value("exerciseId"),
					pluginId(input.reference),
				),
				selection: {
					id: selectedField(column(equipmentTable, "id"), EntityId),
					name: selectedField(column(equipmentTable, "name"), Schema.String),
					relationshipId: selectedField(column(relationship, "id"), Schema.String),
					ownership: selectedField(column(relationship, "ownership"), RowOwnership),
				},
			}),
		},
	});
};
/** How many exercises one taxonomy read covers. */
export const WORKOUT_TAXONOMY_BATCH = 100;

export const workoutExerciseTaxonomyRecipe = (input: {
	readonly reference: PluginIdentityReference;
}) => {
	const inputParameters = parameters({
		fields: {
			exerciseIds: {
				type: "array",
				validation: { required: true },
				description: "exerciseIds for this selection",
				label: catalogMessage("query-parameter.exercise"),
				items: {
					type: "string",
					description: "Selected ID",
					label: catalogMessage("query-parameter.id"),
				},
			},
		},
	});
	const exercise = table("entity", "exercise");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ exercises }) => Result.succeed(exercises),
		queries: {
			exercises: selectedRows(exercise, {
				limit: WORKOUT_TAXONOMY_BATCH,
				orderBy: [ascending(column(exercise, "id"))],
				selection: { id: selectedField(column(exercise, "id"), EntityId) },
				include: {
					targets: exerciseTargetInclude(exercise),
					equipment: exerciseEquipmentInclude(exercise),
				},
				where: and(
					inArray(column(exercise, "id"), inputParameters.list("exerciseIds")),
					entitySchemaPredicate(exercise, "exercise", input.reference),
				),
			}),
		},
	});
};

/** One page of an exercise's target or equipment links, in link order after `after`. */
export const exerciseLinkPageRecipe = (input: {
	readonly reference: PluginIdentityReference;
	readonly kind: keyof typeof exerciseLinkSlugs;
}) => {
	const inputParameters = parameters({
		fields: {
			after: {
				type: "string",
				defaultValue: "",
				label: catalogMessage("query-parameter.id"),
				description: "The link ID the page starts after",
			},
			exerciseId: {
				type: "string",
				validation: { required: true },
				description: "exerciseId for this selection",
				label: catalogMessage("query-parameter.exercise"),
			},
		},
	});
	const relationship = table("relationship", "exerciseLinkPageRelationship");
	const linked = table("entity", "exerciseLinkPageEntity");
	const link = exerciseLink(
		input.kind,
		relationship,
		linked,
		inputParameters.value("exerciseId"),
		pluginId(input.reference),
	);
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ links }) => Result.succeed(links),
		queries: {
			links: selectedRows(relationship, {
				joins: link.joins,
				limit: EXERCISE_LINK_INCLUDE_LIMIT,
				orderBy: [ascending(column(relationship, "id"))],
				where: and(link.where, gt(column(relationship, "id"), inputParameters.value("after"))),
				selection: {
					id: selectedField(column(linked, "id"), EntityId),
					name: selectedField(column(linked, "name"), Schema.String),
					relationshipId: selectedField(column(relationship, "id"), Schema.String),
					role: selectedField(
						propertyText(relationship, "role"),
						Schema.NullOr(exerciseTargetRoleSchema),
					),
				},
			}),
		},
	});
};
