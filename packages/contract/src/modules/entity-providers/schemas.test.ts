import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import {
	ImportEntityBody,
	SearchProviderEntitiesBody,
	SearchProviderEntitiesResponse,
} from "./schemas";

describe("provider entity boundary schemas", () => {
	it.effect(
		"rejects invalid search options and undeclared fields",
		() =>
			Effect.gen(function* () {
				const body = { page: 1, pageSize: 20, query: "item", providerId: "provider_1" };
				const response = {
					items: [],
					providerId: "provider_1",
					rootEntitySchemaSlug: "item",
					providerName: { namespace: "test-plugin", key: "provider.items.name" },
				};

				yield* Effect.flip(
					Schema.decodeUnknownEffect(SearchProviderEntitiesBody)({
						...body,
						savedViewSlug: "all-items",
					}),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(SearchProviderEntitiesBody)({ ...body, options: [] }),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(SearchProviderEntitiesResponse)({
						...response,
						items: [{ metadata: [], title: "The Work", externalId: "item_1" }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(SearchProviderEntitiesResponse)({
						...response,
						items: [{ extraField: true, title: "The Work", externalId: "item_1" }],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"accepts only the provider id and external id for imports",
		() =>
			Effect.gen(function* () {
				const body = { externalId: "item_1", providerId: "provider_1" };

				expect(yield* Schema.decodeEffect(ImportEntityBody)(body)).toEqual<unknown>(body);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(ImportEntityBody)({ ...body, entitySchemaSlug: "item" }),
				);
			}),
		testTimeout,
	);
});
