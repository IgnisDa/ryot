import { describe, expect, test } from "bun:test";

import {
	decodeOffsetContinuation,
	defineProvider,
	offsetCoverage,
	providerDetailsResultSchema,
	providerOperationContracts,
	providerRelatedInputSchema,
	providerRelatedResultSchema,
	providerResolveResultSchema,
	providerSearchInputSchema,
	providerSearchOptionsInputSchema,
	providerSearchOptionsResultSchema,
	providerSearchResultSchema,
	providerTranslateResultSchema,
	searchPageDetails,
} from "@ryot-io/plugin-backend-sdk/provider";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Option, Schema } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { SANDBOX_SCRIPT_DEFINITION } from "../src/driver";

const provider = defineProvider({
	slug: "test.provider",
	entitySchema: "record",
	name: { key: "test.provider" },
	information: { source: "Test source" },
	operations: {
		details: () => Effect.die("unused"),
		translate: (input) => Effect.succeed({ name: input.name }),
		related: () => Effect.succeed({ entities: [], coverage: { status: "complete" as const } }),
		resolve: (input) =>
			Effect.succeed({ externalId: input.value === "known" ? "provider-1" : null }),
		"search-options": () =>
			Effect.succeed({ sources: { statuses: [{ value: "active", label: "Active" }] } }),
	},
});

const execution = (sandboxScriptId: string) => ({ metadata: {}, sandboxScriptId });

describe("provider definitions", () => {
	test("declares the operations it defines in standard order under its own slug", () => {
		expect(provider.definitionType).toBe(SANDBOX_SCRIPT_DEFINITION);
		expect(provider.manifest).toMatchObject({
			kind: "provider",
			name: "test.provider",
			slug: "test.provider",
			providerOperations: ["details", "search-options", "related", "resolve", "translate"],
		});
	});

	it.effect(
		"requires and preserves the canonical name in translation input",
		() =>
			Effect.gen(function* () {
				const translate = providerOperationContracts.translate.input;
				const input = {
					properties: {},
					language: "es",
					externalId: "record-1",
					name: " Canonical record ",
					entitySchemaSlug: "record",
				};
				expect(yield* Schema.decodeEffect(translate)(input)).toEqual(input);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(translate)({
						properties: {},
						language: "es",
						externalId: "record-1",
						entitySchemaSlug: "record",
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"runs an operation with its standard contract",
		() =>
			Effect.gen(function* () {
				const resolve = providerTestOperation("resolve", provider.operations.resolve);
				expect(resolve.output).toBe(providerResolveResultSchema);
				expect(
					yield* runSandboxTestScript(
						resolve,
						{ value: "known", identifierType: "sku" },
						defineSandboxTestHost(provider.manifest, {}),
						execution("provider-resolve"),
					),
				).toEqual({ externalId: "provider-1" });
			}),
		testTimeout,
	);

	it.effect(
		"accepts optional JSON-object search options",
		() =>
			Effect.gen(function* () {
				expect(yield* Schema.decodeEffect(providerSearchInputSchema)({ query: "query" })).toEqual({
					page: 1,
					pageSize: 20,
					query: "query",
					restricted: false,
				});
				expect(
					yield* Schema.decodeEffect(providerSearchInputSchema)({
						query: "query",
						options: { passRawQuery: true, filters: { genreIds: ["5"] } },
					}),
				).toEqual({
					page: 1,
					pageSize: 20,
					query: "query",
					restricted: false,
					options: { passRawQuery: true, filters: { genreIds: ["5"] } },
				});
				expect(
					yield* Schema.decodeEffect(providerSearchInputSchema)({
						query: "query",
						restricted: true,
					}),
				).toMatchObject({ restricted: true });
				yield* Effect.flip(Schema.decodeUnknownEffect(providerSearchInputSchema)({ options: [] }));
			}),
		testTimeout,
	);

	it.effect(
		"supports the search-options provider operation",
		() =>
			Effect.gen(function* () {
				const searchOptions = providerTestOperation(
					"search-options",
					provider.operations["search-options"],
				);

				expect(searchOptions.input).toBe(providerSearchOptionsInputSchema);
				expect(searchOptions.output).toBe(providerSearchOptionsResultSchema);
				expect(yield* Schema.decodeEffect(searchOptions.input)({})).toEqual({});
			}),
		testTimeout,
	);
});

describe("provider related pages", () => {
	const group = {
		entities: [],
		direction: "outgoing" as const,
		coverage: { status: "complete" },
		synchronization: "authoritative" as const,
		relationshipSchemaSlug: "company-to-record",
	};
	const details = (continuation: unknown) => ({
		properties: {},
		name: "Company",
		relatedEntityGroups: [{ ...group, coverage: { continuation, status: "more" as const } }],
	});

	it.effect(
		"selects the related operation contract",
		() =>
			Effect.gen(function* () {
				const definition = providerTestOperation("related", provider.operations.related);

				expect(definition.input).toBe(providerRelatedInputSchema);
				expect(definition.output).toBe(providerRelatedResultSchema);
				expect(
					yield* Schema.decodeEffect(definition.input)({
						properties: {},
						direction: "outgoing",
						externalId: " company-1 ",
						continuation: { page: 2 },
						entitySchemaSlug: "company",
						relationshipSchemaSlug: "company-to-record",
					}),
				).toEqual({
					properties: {},
					direction: "outgoing",
					externalId: "company-1",
					continuation: { page: 2 },
					entitySchemaSlug: "company",
					relationshipSchemaSlug: "company-to-record",
				});
				const host = defineSandboxTestHost(provider.manifest, {});
				expect(
					yield* runSandboxTestScript(
						definition,
						{
							properties: {},
							direction: "outgoing",
							externalId: "company-1",
							continuation: { page: 2 },
							entitySchemaSlug: "company",
							relationshipSchemaSlug: "company-to-record",
						},
						host,
						execution("provider-related"),
					),
				).toEqual({ entities: [], coverage: { status: "complete" } });
			}),
		testTimeout,
	);

	it.effect(
		"accepts a group continuation up to 4 KiB encoded and rejects larger ones",
		() =>
			Effect.gen(function* () {
				const fits = { cursor: "a".repeat(4 * 1024 - '{"cursor":""}'.length) };
				expect(
					yield* Schema.decodeUnknownEffect(providerDetailsResultSchema)(details(fits)),
				).toMatchObject({
					relatedEntityGroups: [{ coverage: { status: "more", continuation: fits } }],
				});
				expect(
					(yield* Effect.flip(
						Schema.decodeUnknownEffect(providerDetailsResultSchema)(
							details({ cursor: "a".repeat(4 * 1024) }),
						),
					)).message,
				).toContain("at most 4096 bytes");
				expect(
					(yield* Effect.flip(
						Schema.decodeEffect(providerRelatedResultSchema)({
							entities: [],
							coverage: { status: "more", continuation: { cursor: "a".repeat(4 * 1024) } },
						}),
					)).message,
				).toContain("at most 4096 bytes");
				expect(
					(yield* Effect.flip(
						Schema.decodeEffect(providerRelatedInputSchema)({
							properties: {},
							direction: "outgoing",
							externalId: "company-1",
							entitySchemaSlug: "company",
							relationshipSchemaSlug: "company-to-record",
							continuation: { cursor: "a".repeat(4 * 1024) },
						}),
					)).message,
				).toContain("at most 4096 bytes");
			}),
		testTimeout,
	);
});

describe("provider result contracts", () => {
	it.effect(
		"validates search, recursive details, resolve, and translation values",
		() =>
			Effect.gen(function* () {
				expect(
					yield* Schema.decodeEffect(providerSearchResultSchema)({
						items: [
							{
								title: " Item ",
								externalId: " item-1 ",
								metadata: [" 2024 ", 2024],
								imageUrl: " https://images.test/item.jpg ",
							},
						],
					}),
				).toEqual({
					items: [
						{
							title: "Item",
							externalId: "item-1",
							metadata: ["2024", 2024],
							imageUrl: "https://images.test/item.jpg",
						},
					],
				});
				yield* Effect.flip(
					Schema.decodeUnknownEffect(providerSearchResultSchema)({
						items: [{ metadata: [], title: "Item", externalId: "item-1" }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(providerSearchResultSchema)({
						items: [{ title: "Item", metadata: ["   "], externalId: "item-1" }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(providerSearchResultSchema)({
						items: [{ title: "Item", externalId: "item-1", metadata: [Number.NaN] }],
					}),
				);
				expect(
					yield* Schema.decodeEffect(providerSearchResultSchema)({
						items: [],
						details: { totalItems: 1, nextPage: null },
					}),
				).toEqual({ items: [], details: { totalItems: 1, nextPage: null } });
				yield* Effect.flip(
					Schema.decodeEffect(providerSearchResultSchema)({
						items: [],
						details: { nextPage: null, totalItems: Number.NaN },
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(providerSearchResultSchema)({
						items: [],
						details: { totalItems: 1, nextPage: Number.POSITIVE_INFINITY },
					}),
				);
				expect(
					yield* Schema.decodeEffect(providerDetailsResultSchema)({
						name: "Item",
						properties: { year: 2024 },
						expectedChildEntitySchemaSlug: "item-part",
						relatedEntityGroups: [
							{
								direction: "incoming",
								synchronization: "additive",
								coverage: { status: "complete" },
								relationshipSchemaSlug: "person-to-item",
								entities: [
									{ name: "Creator", externalId: "person-1", providerSlug: "person.test" },
								],
							},
						],
						childEntities: [
							{
								name: "Part 1",
								externalId: "part-1",
								properties: { number: 1 },
								entitySchemaSlug: "item-part",
								expectedChildEntitySchemaSlug: "item-subpart",
								childEntities: [
									{
										name: "Subpart 1",
										externalId: "subpart-1",
										properties: { number: 1 },
										entitySchemaSlug: "item-subpart",
									},
								],
							},
						],
					}),
				).toMatchObject({
					name: "Item",
					expectedChildEntitySchemaSlug: "item-part",
					childEntities: [{ expectedChildEntitySchemaSlug: "item-subpart" }],
				});
				expect(
					yield* Schema.decodeEffect(providerResolveResultSchema)({ externalId: null }),
				).toEqual({ externalId: null });
				expect(
					yield* Schema.decodeEffect(providerTranslateResultSchema)({
						name: "Localized",
						properties: { description: "Translated" },
					}),
				).toEqual({ name: "Localized", properties: { description: "Translated" } });
			}),
		testTimeout,
	);
});

describe("provider paging", () => {
	test("offers a next search page only while earlier pages leave items", () => {
		expect(searchPageDetails({ page: 2, pageSize: 10 }, 21)).toEqual({
			nextPage: 3,
			totalItems: 21,
		});
		expect(searchPageDetails({ page: 3, pageSize: 10 }, 21)).toEqual({
			totalItems: 21,
			nextPage: null,
		});
	});

	test("round-trips offset coverage and rejects offsets past the total", () => {
		const coverage = offsetCoverage({ total: 40, nextOffset: 20 });
		expect(offsetCoverage({ total: 40, nextOffset: null })).toEqual({ status: "complete" });
		expect(coverage.status === "more" && decodeOffsetContinuation(coverage.continuation)).toEqual(
			Option.some({ total: 40, offset: 20 }),
		);
		expect(decodeOffsetContinuation({ offset: 5, total: null })).toEqual(
			Option.some({ offset: 5, total: null }),
		);
		expect(Option.isNone(decodeOffsetContinuation({ total: 4, offset: 5 }))).toBe(true);
	});
});
