import { SignalCatalogState } from "@ryot-io/contract/modules/automations/schemas";
import { PluginSignalAudiencePolicy } from "@ryot-io/contract/modules/plugins/manifest";
import { SignalSchemaSlug } from "@ryot-io/contract/schema/brands";
import { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { Message } from "@ryot-io/i18n/message";
import {
	ascending,
	column,
	defineRecipe,
	eq,
	literal,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { Result, Schema } from "effect";

const signal = table("signalSchema", "signal");

export const activeSignalSchemasRecipe = defineRecipe({
	map: ({ signals }) => Result.succeed(signals),
	queries: {
		signals: selectedRows(signal, {
			limit: 20,
			where: eq(column(signal, "catalogState"), literal("active")),
			orderBy: [ascending(column(signal, "slug")), ascending(column(signal, "id"))],
			selection: {
				name: selectedField(column(signal, "name"), Message),
				id: selectedField(column(signal, "id"), Schema.String),
				slug: selectedField(column(signal, "slug"), SignalSchemaSlug),
				catalogState: selectedField(column(signal, "catalogState"), SignalCatalogState),
				pluginId: selectedField(column(signal, "pluginId"), Schema.NullOr(Schema.String)),
				propertiesSchema: selectedField(column(signal, "propertiesSchema"), PropertySchema),
				audiencePolicy: selectedField(column(signal, "audiencePolicy"), PluginSignalAudiencePolicy),
			},
		}),
	},
});
