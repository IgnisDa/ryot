import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	ascending,
	column,
	defineRecipe,
	entitySchemaPredicate,
	eventSchemaPredicate,
	latestEventField,
	type Recipe,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import type { PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

export const itemsRecipe = (plugin: PluginIdentityReference) => {
	const item = table("entity", "item");
	const logged = table("event", "logged");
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
					lastLoggedAt: selectedField(
						latestEventField(logged, {
							select: column(logged, "occurredAt"),
							where: eventSchemaPredicate(logged, item, "item", "logged", plugin),
						}),
						Schema.NullOr(Schema.String),
					),
				},
			}),
		},
	});
};

export type ItemsPage = Recipe.Success<ReturnType<typeof itemsRecipe>>;
