export default {
	crons: [],
	savedViews: [],
	entitySchemas: [],
	signalSchemas: [],
	userBootstrap: [],
	relationshipSchemas: [],
	httpOrigins: ["https://example.com"],
	configSchema: { fields: {}, unknownKeys: "strict" },
	httpRateLimits: [
		{ requests: 1, key: "test-api", intervalMs: 1000, origins: ["https://example.com/"] },
	],
	metadata: {
		icon: "test",
		version: "1.0.0",
		packageId: "test/cli",
		name: { key: "plugin.name" },
		description: { key: "plugin.description" },
	},
	client: {
		homeView: null,
		exports: {
			"home-summary": {
				kind: "component",
				entry: "client/entries/home.tsx",
				automaticEntityPresentations: false,
			},
		},
	},
};
