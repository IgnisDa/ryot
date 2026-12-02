import {
	PluginPackageReference,
	SavedViewReference,
} from "@ryot-app/contract/modules/plugins/references";
import {
	PluginInstallationHealth,
	type PluginRevisionClient,
} from "@ryot-app/contract/modules/plugins/schemas";
import { PluginId, PluginPackageId } from "@ryot-app/contract/schema/brands";
import { Message, stampNamespace } from "@ryot-app/i18n/message";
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
	selectedRow,
	selectedRows,
	table,
} from "@ryot-app/ryotql";
import { Result, Schema } from "effect";

const user = table("user", "user");
const plugin = table("plugin", "plugin");
const installation = table("pluginInstallation", "installation");

export const pluginClientCatalogRecipe = defineRecipe({
	map: ({ catalog, installations }) =>
		Result.succeed({ ...installations, version: catalog.version }),
	queries: {
		catalog: selectedRow(user, {
			selection: { version: selectedField(column(user, "pluginCatalogVersion"), Schema.String) },
		}),
		installations: selectedRows(installation, {
			limit: 100,
			joins: [join("inner", plugin, eq(column(plugin, "id"), column(installation, "pluginId")))],
			where: and(
				eq(column(plugin, "status"), literal("active")),
				isNotNull(column(plugin, "clientApiVersion")),
			),
			orderBy: [
				ascending(column(installation, "sortOrder")),
				ascending(column(plugin, "packageId")),
				ascending(column(installation, "id")),
			],
			selection: {
				name: selectedField(column(plugin, "name"), Message),
				pluginId: selectedField(column(plugin, "id"), PluginId),
				icon: selectedField(column(plugin, "icon"), Schema.String),
				packageId: selectedField(column(plugin, "packageId"), PluginPackageId),
				contentHash: selectedField(column(plugin, "contentHash"), Schema.String),
				installationId: selectedField(column(installation, "id"), Schema.String),
				isHidden: selectedField(column(installation, "isHidden"), Schema.Boolean),
				sortOrder: selectedField(column(installation, "sortOrder"), Schema.Finite),
				health: selectedField(column(installation, "health"), PluginInstallationHealth),
				scope: selectedField(column(plugin, "scope"), PluginPackageReference.fields.scope),
				clientApiVersion: selectedField(column(plugin, "clientApiVersion"), Schema.Literal(1)),
				homeSavedView: selectedField(
					column(installation, "homeSavedView"),
					Schema.NullOr(SavedViewReference),
				),
			},
		}),
	},
});

export type PluginClientCatalogRow = PluginClientCatalogPage["items"][number];
export type PluginClientCatalogPage = Recipe.Success<typeof pluginClientCatalogRecipe>;

export const pluginClientCatalogEntry = (
	row: PluginClientCatalogRow,
	client: PluginRevisionClient,
) => ({
	...row,
	clientEntities: client.clientEntities,
	assistantStarters:
		client.assistantStarters?.map((starter) => stampNamespace(row.pluginId, starter)) ?? null,
});

export type PluginClientCatalog = Array<PluginClientCatalogEntry>;
export type PluginClientCatalogEntry = ReturnType<typeof pluginClientCatalogEntry>;
