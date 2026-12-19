import { defineProvider } from "@ryot-io/plugin-backend-sdk/provider";
import { Effect } from "@ryot-io/plugin-kit/effect";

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
