import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	defineRecipe,
	entitySchemaPredicate,
	eq,
	parameters,
	propertyText,
	type Recipe,
	selectedField,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import type { PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import { catalogMessage } from "./messages.generated";

export const itemsRecipe = (plugin: PluginIdentityReference) => {
	const item = table("entity", "item");
	return defineRecipe({
		map: ({ items }) => Result.succeed(items),
		queries: {
			items: selectedRows(item, {
				limit: 100,
				where: entitySchemaPredicate(item, "item", plugin),
				orderBy: [ascending(column(item, "name")), ascending(column(item, "id"))],
				selection: {
					id: selectedField(column(item, "id"), Schema.String),
					name: selectedField(column(item, "name"), Schema.String),
				},
			}),
		},
	});
};

export const itemRecipe = (plugin: PluginIdentityReference) => {
	const item = table("entity", "item");
	const args = parameters({
		fields: {
			itemId: {
				type: "string",
				validation: { required: true },
				description: "The item to read",
				label: catalogMessage("query-parameter.item"),
			},
		},
	});
	return defineRecipe({
		parameters: args.schema,
		map: ({ item: found }) => Result.succeed(found ?? null),
		queries: {
			item: selectedOptionalRow(item, {
				orderBy: [ascending(column(item, "id"))],
				where: and(
					eq(column(item, "id"), args.value("itemId")),
					entitySchemaPredicate(item, "item", plugin),
				),
				selection: {
					name: selectedField(column(item, "name"), Schema.String),
					description: selectedField(
						propertyText(item, "description"),
						Schema.NullOr(Schema.String),
					),
				},
			}),
		},
	});
};

export type ItemsPage = Recipe.Success<ReturnType<typeof itemsRecipe>>;

export type ItemDetails = Recipe.Success<ReturnType<typeof itemRecipe>>;
