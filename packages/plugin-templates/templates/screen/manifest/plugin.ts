import { definePlugin } from "@ryot-io/plugin-kit/manifest";

import { catalogMessage } from "../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";
import { recentRecipe } from "../shared/recent-recipe";

export default definePlugin({
	crons: [],
	savedViews: [],
	entitySchemas: [],
	signalSchemas: [],
	userBootstrap: [],
	httpRateLimits: [],
	relationshipSchemas: [],
	configSchema: { fields: {}, unknownKeys: "strict" },
	metadata: {
		icon: "history",
		version: "0.1.0",
		packageId: PLUGIN_PACKAGE_ID,
		name: catalogMessage("plugin.name"),
		description: catalogMessage("plugin.description"),
	},
	queries: {
		recent: {
			kind: "document",
			document: recentRecipe().document,
			title: "List recently added items",
			description: "The items the person added most recently, of every type.",
		},
	},
	client: {
		entities: {},
		homeView: null,
		capabilities: [],
		routes: { "/": "recent" },
		exports: {
			recent: {
				kind: "page",
				settingsSchema: { fields: {} },
				entry: "client/entries/recent.tsx",
				automaticEntityPresentations: false,
			},
		},
	},
});
