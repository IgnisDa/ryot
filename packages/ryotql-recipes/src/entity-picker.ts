import { EntityEditorDeclaration } from "@ryot-io/contract/modules/plugins/manifest/entity-schemas";
import {
	type EntitySchemaReference,
	ownerIdentityReference,
} from "@ryot-io/contract/modules/plugins/references";
import { EntityId } from "@ryot-io/contract/schema/brands";
import { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	and,
	ascending,
	column,
	contains,
	defineRecipe,
	entitySchemaPredicate,
	eq,
	literal,
	type Recipe,
	schemaOwnerPredicate,
	selectedField,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { parameters } from "@ryot-io/ryotql/authoring";
import { Result, Schema } from "effect";

import { providerExternalIdLookup } from "./provider-entity-links";

const ENTITY_PICKER_PAGE_SIZE = 30;

export const entityPickerSchemaRecipe = (input: { readonly schema: EntitySchemaReference }) => {
	const definition = table("entitySchema", "pickerSchema");
	return defineRecipe({
		map: ({ definition: found }) => Result.succeed(found ?? null),
		queries: {
			definition: selectedOptionalRow(definition, {
				orderBy: [ascending(column(definition, "id"))],
				where: and(
					eq(column(definition, "slug"), literal(input.schema.slug)),
					schemaOwnerPredicate(definition, "pluginId", ownerIdentityReference(input.schema.owner)),
				),
				selection: {
					name: selectedField(column(definition, "name"), Message),
					propertiesSchema: selectedField(column(definition, "propertiesSchema"), PropertySchema),
					editor: selectedField(
						column(definition, "editor"),
						Schema.NullOr(EntityEditorDeclaration),
					),
				},
			}),
		},
	});
};

export type EntityPickerSchema = Recipe.Success<ReturnType<typeof entityPickerSchemaRecipe>>;

export const entityPickerEntitiesRecipe = (input: { readonly schema: EntitySchemaReference }) => {
	const recipeParameters = parameters({
		fields: {
			query: {
				type: "string",
				defaultValue: "",
				description: "Query query",
				label: kernelMessage("recipe.parameter.search"),
			},
		},
	});

	const entity = table("entity", "pickerEntity");

	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ entities }) => Result.succeed(entities),
		queries: {
			entities: selectedRows(entity, {
				limit: ENTITY_PICKER_PAGE_SIZE,
				orderBy: [ascending(column(entity, "name")), ascending(column(entity, "id"))],
				selection: {
					id: selectedField(column(entity, "id"), EntityId),
					name: selectedField(column(entity, "name"), Schema.String),
				},
				where: and(
					entitySchemaPredicate(
						entity,
						input.schema.slug,
						ownerIdentityReference(input.schema.owner),
					),
					contains(column(entity, "name"), recipeParameters.value("query")),
				),
			}),
		},
	});
};

export type EntityPickerEntitiesPage = Recipe.Success<
	ReturnType<typeof entityPickerEntitiesRecipe>
>;

export const entityPickerMaterializedRecipe = (input: {
	readonly schema: EntitySchemaReference;
}) => {
	const entity = table("entity", "pickerMaterialized");
	const lookup = providerExternalIdLookup({
		entity,
		entitySchemaSlug: input.schema.slug,
		owner: ownerIdentityReference(input.schema.owner),
		selection: { externalId: selectedField(column(entity, "externalId"), Schema.String) },
	});
	return defineRecipe({
		parameters: lookup.parameters,
		queries: { materialized: lookup.query },
		map: ({ materialized }) => Result.succeed(materialized),
	});
};
