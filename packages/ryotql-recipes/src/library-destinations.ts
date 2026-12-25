import { ProviderLibraryMembership } from "@ryot-io/contract/modules/entity-providers/schemas";
import { EntitySchemaSlug, PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { Message } from "@ryot-io/i18n/message";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	isNotNull,
	join,
	literal,
	type Recipe,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { Result, Schema } from "effect";

const entity = table("entitySchema", "entity");
const plugin = table("plugin", "plugin");

export const libraryDestinationsRecipe = defineRecipe({
	map: ({ destinations }) =>
		Result.succeed({
			...destinations,
			items: destinations.items.map(({ slug, pluginId, ...item }) => ({
				...item,
				schema: { slug, owner: { pluginId, kind: "plugin" as const } },
			})),
		}),
	queries: {
		destinations: selectedRows(entity, {
			limit: 100,
			orderBy: [ascending(column(plugin, "id")), ascending(column(entity, "id"))],
			joins: [join("inner", plugin, eq(column(plugin, "id"), column(entity, "pluginId")))],
			where: and(
				isNotNull(column(entity, "library")),
				eq(column(plugin, "status"), literal("active")),
			),
			selection: {
				name: selectedField(column(entity, "name"), Message),
				id: selectedField(column(entity, "id"), Schema.String),
				pluginId: selectedField(column(plugin, "id"), PluginId),
				packageId: selectedField(column(plugin, "packageId"), PluginPackageId),
				workspace: selectedField(column(plugin, "name"), Message),
				icon: selectedField(column(entity, "icon"), Schema.String),
				slug: selectedField(column(entity, "slug"), EntitySchemaSlug),
				library: selectedField(column(entity, "library"), ProviderLibraryMembership),
			},
		}),
	},
});
export type LibraryDestination = Recipe.Success<typeof libraryDestinationsRecipe>["items"][number];
