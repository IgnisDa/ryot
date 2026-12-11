import { httpCallJson } from "@ryot-io/plugin-backend-sdk/http";
import { defineProviderOperation, searchPageDetails } from "@ryot-io/plugin-backend-sdk/provider";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

const API_URL = "https://api.example.com";

const SearchResponse = Schema.Struct({
	total: Schema.Int,
	results: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
});

const ItemResponse = Schema.Struct({
	title: Schema.String,
	description: Schema.NullOr(Schema.String),
});

export const search = defineProviderOperation("search", (input, host) =>
	Effect.gen(function* () {
		const query = new URLSearchParams({
			q: input.query,
			page: String(input.page),
			limit: String(input.pageSize),
		});
		const response = yield* Schema.decodeUnknownEffect(SearchResponse)(
			yield* httpCallJson(host, "Example", "GET", `${API_URL}/search?${query.toString()}`),
		);
		return {
			details: searchPageDetails(input, response.total),
			items: response.results.map((result) => ({ title: result.title, externalId: result.id })),
		};
	}),
);

export const details = defineProviderOperation("details", (input, host) =>
	Effect.gen(function* () {
		const item = yield* Schema.decodeUnknownEffect(ItemResponse)(
			yield* httpCallJson(
				host,
				"Example",
				"GET",
				`${API_URL}/items/${encodeURIComponent(input.externalId)}`,
			),
		);
		return { name: item.title, properties: { description: item.description } };
	}),
);
