import { definePlugin } from "@ryot-io/plugin-kit/manifest";

import { itemsRecipe } from "../shared/items-recipe";
import { catalogMessage } from "../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";

const page = (entry: string) => ({
	entry,
	kind: "page" as const,
	settingsSchema: { fields: {} },
	automaticEntityPresentations: false,
});

export default definePlugin({
	crons: [],
	savedViews: [],
	signalSchemas: [],
	userBootstrap: [],
	httpRateLimits: [],
	relationshipSchemas: [],
	configSchema: { fields: {}, unknownKeys: "strict" },
	metadata: {
		version: "0.1.0",
		icon: "clipboard-list",
		packageId: PLUGIN_PACKAGE_ID,
		name: catalogMessage("plugin.name"),
		description: catalogMessage("plugin.description"),
	},
	queries: {
		items: {
			kind: "document",
			title: "List items",
			document: itemsRecipe({ kind: "self" }).document,
			description: "Every item with when it was last logged.",
		},
	},
	client: {
		homeView: null,
		capabilities: [],
		routes: { "/": "home", "/new": "new-item" },
		entities: { item: { detailPage: "item-page" } },
		exports: {
			home: page("client/entries/home.tsx"),
			"new-item": page("client/entries/new-item.tsx"),
			"item-page": page("client/entries/item-page.tsx"),
		},
	},
	entitySchemas: [
		{
			slug: "item",
			icon: "clipboard-list",
			editor: { deletable: true, relationships: [] },
			name: catalogMessage("entity-schema.item.name"),
			eventSchemas: [
				{
					slug: "logged",
					propertiesSchema: { fields: {} },
					name: catalogMessage("event-schema.logged.name"),
				},
			],
			propertiesSchema: {
				fields: {
					notes: {
						type: "string",
						label: catalogMessage("property.notes"),
						description: "Anything worth remembering about this item",
					},
				},
			},
		},
	],
});
