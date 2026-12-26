import { PluginPackageReference } from "@ryot-io/contract/modules/plugins/references";
import {
	PluginInstallationHealth,
	type PluginRevisionClient,
} from "@ryot-io/contract/modules/plugins/schemas";
import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { Message, stampNamespace } from "@ryot-io/i18n/message";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	join,
	literal,
	type Recipe,
	selectedField,
	selectedRow,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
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
				eq(column(plugin, "hasClient"), literal(true)),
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
				activationId: selectedField(column(plugin, "activationId"), Schema.String),
				sortOrder: selectedField(column(installation, "sortOrder"), Schema.Finite),
				dataAllowed: selectedField(column(installation, "dataAllowed"), Schema.Boolean),
				health: selectedField(column(installation, "health"), PluginInstallationHealth),
				scope: selectedField(column(plugin, "scope"), PluginPackageReference.fields.scope),
			},
		}),
	},
});

export type PluginClientCatalogRow = PluginClientCatalogPage["items"][number];
type PluginClientCatalogPage = Recipe.Success<typeof pluginClientCatalogRecipe>;

export const pluginClientCatalogEntry = (
	row: PluginClientCatalogRow,
	client: PluginRevisionClient,
) => ({
	...row,
	...client,
	assistantStarters:
		client.assistantStarters?.map((starter) => stampNamespace(row.pluginId, starter)) ?? null,
	gettingStarted: Object.entries(client.gettingStarted ?? {}).map(([slug, step]) => ({
		slug,
		opens: step.opens,
		sortOrder: step.sortOrder,
		completedBy: step.completedBy,
		title: stampNamespace(row.pluginId, step.title),
		action: stampNamespace(row.pluginId, step.action),
	})),
});

export type PluginClientCatalog = Array<PluginClientCatalogEntry>;
export type PluginClientCatalogEntry = ReturnType<typeof pluginClientCatalogEntry>;
