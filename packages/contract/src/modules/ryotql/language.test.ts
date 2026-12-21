import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { PluginId } from "../../schema/brands";
import { mapPluginIdentityReferences, RyotQLDocument } from "./language";

const document = {
	queries: {
		collections: {
			from: { table: "entity", alias: "collection" },
			output: {
				orderBy: [],
				type: "rows",
				pagination: { limit: 20 },
				fields: [{ key: "id", expr: { field: "id", type: "column", tableAlias: "collection" } }],
			},
		},
	},
} as const;

const makeDocument = (expr: unknown) => ({
	queries: {
		entities: {
			from: { table: "entity", alias: "entity" },
			output: {
				orderBy: [],
				type: "rows",
				pagination: { limit: 20 },
				fields: [{ expr, key: "value" }],
			},
		},
	},
});

describe("RyotQLDocument", () => {
	it.effect(
		"decodes JSON elements joins and maps plugin identities in their expressions",
		() =>
			Effect.gen(function* () {
				const elements = {
					mode: "inner",
					alias: "element",
					type: "jsonElements",
					expr: {
						type: "conditional",
						whenFalse: { value: null, type: "literal" },
						condition: {
							type: "isNotNull",
							expr: { type: "pluginId", reference: { kind: "self" } },
						},
						whenTrue: {
							path: ["items"],
							type: "jsonPath",
							expr: { type: "column", field: "properties", tableAlias: "collection" },
						},
					},
				} as const;
				const withElements = {
					queries: { collections: { ...document.queries.collections, joins: [elements] } },
				} as const;
				const decoded = yield* Schema.decodeEffect(RyotQLDocument)(withElements);

				const local = { kind: "local", pluginId: PluginId.make("plugin-a") } as const;
				expect(mapPluginIdentityReferences(decoded, () => local)).toMatchObject({
					queries: {
						collections: {
							joins: [{ expr: { condition: { expr: { type: "pluginId", reference: local } } } }],
						},
					},
				});
				const localDateDocument = yield* Schema.decodeUnknownEffect(RyotQLDocument)(
					makeDocument({
						timeZone: "UTC",
						type: "localDate",
						expr: {
							type: "conditional",
							whenTrue: { type: "currentDate" },
							whenFalse: { type: "currentDate" },
							condition: {
								operator: "eq",
								type: "comparison",
								right: { type: "literal", value: "plugin-a" },
								left: { type: "pluginId", reference: { kind: "self" } },
							},
						},
					}),
				);
				expect(mapPluginIdentityReferences(localDateDocument, () => local)).toMatchObject({
					queries: {
						entities: {
							output: {
								fields: [{ expr: { expr: { condition: { left: { reference: local } } } } }],
							},
						},
					},
				});
			}),
		testTimeout,
	);
});
