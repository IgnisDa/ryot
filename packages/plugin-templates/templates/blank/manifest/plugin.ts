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
		icon: "puzzle",
		version: "0.1.0",
		packageId: PLUGIN_PACKAGE_ID,
		name: catalogMessage("plugin.name"),
		description: catalogMessage("plugin.description"),
	},
	client: {
		entities: {},
		homeView: null,
		capabilities: [],
		exports: {
			home: {
				kind: "page",
				routes: ["/"],
				settingsSchema: { fields: {} },
				entry: "client/entries/home.tsx",
				automaticEntityPresentations: false,
			},
		},
	},
});
