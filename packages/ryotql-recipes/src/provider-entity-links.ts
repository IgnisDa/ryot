import type {
	PluginIdentityReference,
	QueryOwnerReference,
} from "@ryot-app/contract/modules/plugins/references";
import type { Predicate, TableReference } from "@ryot-app/contract/modules/ryotql/authored";
import { EntityId, type EntitySchemaSlug } from "@ryot-app/contract/schema/brands";
import { kernelMessage } from "@ryot-app/kernel-messages/message";
import {
	and,
	ascending,
	column,
	defineRecipe,
	entitySchemaPredicate,
	eq,
	exists,
	inArray,
	join,
	relationshipSchemaPredicate,
	selectedField,
	selectedRows,
	type SelectedSelection,
	table,
} from "@ryot-app/ryotql";
import { parameters } from "@ryot-app/ryotql/authoring";
import { Result, Schema } from "effect";

export const providerExternalIdLookup = <const Selection extends SelectedSelection>(input: {
	readonly where?: Predicate;
	readonly selection: Selection;
	readonly entity: TableReference;
	readonly entitySchemaSlug: string;
	readonly owner: QueryOwnerReference;
}) => {
	const recipeParameters = parameters({
		fields: {
			providerId: {
				type: "string",
				description: "Query argument",
				validation: { required: true },
				label: kernelMessage("recipe.parameter.provider"),
			},
			externalIds: {
				type: "array",
				description: "Query argument",
				validation: { required: true },
				label: kernelMessage("recipe.parameter.external-ids"),
				items: {
					type: "string",
					validation: { required: true },
					description: "Query argument value",
					label: kernelMessage("recipe.parameter.value"),
				},
			},
		},
	});
	return {
		parameters: recipeParameters.schema,
		query: selectedRows(input.entity, {
			limit: 100,
			maxLimit: 100,
			selection: input.selection,
			orderBy: [ascending(column(input.entity, "id"))],
			where: and(
				entitySchemaPredicate(input.entity, input.entitySchemaSlug, input.owner),
				eq(column(input.entity, "providerId"), recipeParameters.value("providerId")),
				inArray(column(input.entity, "externalId"), recipeParameters.list("externalIds")),
				...(input.where === undefined ? [] : [input.where]),
			),
		}),
	};
};

export const providerEntityLinksRecipe = (input: {
	readonly relationshipSlug: string;
	readonly librarySchemaSlug: string;
	readonly reference: PluginIdentityReference;
	readonly entitySchemaSlug: EntitySchemaSlug;
}) => {
	const entity = table("entity", "entity");
	const libraryEntity = table("entity", "libraryEntity");
	const membership = table("relationship", "membership");
	const lookup = providerExternalIdLookup({
		entity,
		owner: input.reference,
		entitySchemaSlug: input.entitySchemaSlug,
		selection: {
			entityId: selectedField(column(entity, "id"), EntityId),
			externalId: selectedField(column(entity, "externalId"), Schema.String),
		},
		where: exists(membership, {
			joins: [
				join(
					"inner",
					libraryEntity,
					eq(column(membership, "targetEntityId"), column(libraryEntity, "id")),
				),
			],
			where: and(
				eq(column(membership, "sourceEntityId"), column(entity, "id")),
				relationshipSchemaPredicate(membership, input.relationshipSlug, input.reference),
				entitySchemaPredicate(libraryEntity, input.librarySchemaSlug, input.reference),
			),
		}),
	});

	return defineRecipe({
		parameters: lookup.parameters,
		queries: { links: lookup.query },
		map: ({ links }) => Result.succeed(links),
	});
};
