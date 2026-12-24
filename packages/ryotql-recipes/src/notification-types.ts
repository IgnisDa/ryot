import { PluginId } from "@ryot-io/contract/schema/brands";
import { Message } from "@ryot-io/i18n/message";
import {
	ascending,
	column,
	defineRecipe,
	eq,
	join,
	literal,
	type Recipe,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { Result, Schema } from "effect";

const signal = table("signalSchema", "signal");
const plugin = table("plugin", "signalPlugin");

export const signalNotificationTypesRecipe = defineRecipe({
	map: ({ signals }) => Result.succeed(signals),
	queries: {
		signals: selectedRows(signal, {
			limit: 100,
			where: eq(column(signal, "catalogState"), literal("active")),
			orderBy: [ascending(column(signal, "slug")), ascending(column(signal, "id"))],
			joins: [join("left", plugin, eq(column(plugin, "id"), column(signal, "pluginId")))],
			selection: {
				name: selectedField(column(signal, "name"), Message),
				slug: selectedField(column(signal, "slug"), Schema.String),
				pluginName: selectedField(column(plugin, "name"), Schema.NullOr(Message)),
				pluginId: selectedField(column(signal, "pluginId"), Schema.NullOr(PluginId)),
			},
		}),
	},
});

export type SignalNotificationType = Recipe.Success<
	typeof signalNotificationTypesRecipe
>["items"][number];
