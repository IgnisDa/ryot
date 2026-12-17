import { definePlugin } from "@ryot-io/plugin-kit/manifest";

import { itemRecipe, itemsRecipe } from "../shared/item-recipes";
import { catalogMessage } from "../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";

export default definePlugin({
	crons: [],
	savedViews: [],
	signalSchemas: [],
	userBootstrap: [],
	httpRateLimits: [],
	relationshipSchemas: [],
	httpOrigins: ["https://api.example.com"],
	configSchema: { fields: {}, unknownKeys: "strict" },
	metadata: {
		icon: "globe",
		version: "0.1.0",
		packageId: PLUGIN_PACKAGE_ID,
		name: catalogMessage("plugin.name"),
		description: catalogMessage("plugin.description"),
	},
	queries: {
		item: {
			kind: "document",
			title: "Read an item",
			document: itemRecipe({ kind: "self" }).document,
			description: "One item's name and description.",
		},
		items: {
			kind: "document",
			title: "List items",
			document: itemsRecipe({ kind: "self" }).document,
			description: "Every item added from the online source.",
		},
	},
	entitySchemas: [
		{
			slug: "item",
			icon: "globe",
			eventSchemas: [],
			name: catalogMessage("entity-schema.item.name"),
			propertiesSchema: {
				fields: {
					description: {
						type: "string",
						label: catalogMessage("property.description"),
						description: "What the online source says about this item",
					},
				},
			},
		},
	],
	client: {
		homeView: null,
		capabilities: [],
		routes: { "/": "home" },
		entities: { item: { detailPage: "item-page" } },
		exports: {
			home: {
				kind: "page",
				settingsSchema: { fields: {} },
				entry: "client/entries/home.tsx",
				automaticEntityPresentations: false,
			},
			"item-page": {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/entries/item-page.tsx",
			},
		},
	},
});
