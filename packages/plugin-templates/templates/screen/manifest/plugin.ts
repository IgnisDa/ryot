import { definePlugin } from "@ryot-io/plugin-kit/manifest";

import { catalogMessage } from "../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";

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
	client: {
		entities: {},
		homeView: null,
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
