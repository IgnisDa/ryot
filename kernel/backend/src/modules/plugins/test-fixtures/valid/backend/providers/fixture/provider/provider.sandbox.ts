import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

export default defineProvider({
	slug: "fixture.provider",
	entitySchema: "fixture-entity",
	information: { source: "Fixture" },
	name: { key: "test.fixture-provider" },
	operations: { search: () => Effect.die("unused"), details: () => Effect.die("unused") },
	searchOptionsSchema: {
		unknownKeys: "strict",
		fields: {
			passRawQuery: {
				type: "boolean",
				label: { key: "test.pass-raw-query" },
				description: "Pass the query without modification",
			},
		},
	},
});
