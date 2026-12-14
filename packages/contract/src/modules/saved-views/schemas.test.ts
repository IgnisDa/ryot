import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Result, Schema } from "effect";

import {
	EntityBrowserSavedViewSettings,
	ResultsTableSavedViewSettings,
	SavedViewDisplayValue,
} from "./schemas";

const browserSettings = {
	pageSize: 25,
	addAction: null,
	layouts: ["grid"],
	tableColumns: null,
	defaultLayout: "grid",
	sourceName: "entities",
	controls: { search: "search" },
	summary: { image: null, subtitle: null },
	subject: {
		entityAlias: "entity",
		schemas: [{ slug: "record", owner: { kind: "plugin", pluginId: "plugin-a" } }],
	},
} as const;

describe("saved-view schemas", () => {
	it.effect(
		"decodes canonical managed-asset display values",
		() =>
			Effect.gen(function* () {
				expect(
					yield* Schema.decodeEffect(SavedViewDisplayValue)({
						displayKind: "managed-asset",
						value: { type: "local", key: "covers/item.webp" },
					}),
				).toEqual({
					displayKind: "managed-asset",
					value: { type: "local", key: "covers/item.webp" },
				});
				expect(
					Result.isFailure(
						Schema.decodeUnknownResult(SavedViewDisplayValue)({
							displayKind: "managed-asset",
							value: { type: "local", url: "https://example.com/item.webp" },
						}),
					),
				).toBe(true);
			}),
		testTimeout,
	);

	it.effect(
		"decodes year display values as finite numbers",
		() =>
			Effect.gen(function* () {
				expect(
					yield* Schema.decodeEffect(SavedViewDisplayValue)({ value: 1995, displayKind: "year" }),
				).toEqual({ value: 1995, displayKind: "year" });
				expect(
					Result.isFailure(
						Schema.decodeUnknownResult(SavedViewDisplayValue)({
							value: "1995",
							displayKind: "year",
						}),
					),
				).toBe(true);
			}),
		testTimeout,
	);

	it.effect(
		"decodes canonical configured browser and general-table settings",
		() =>
			Effect.gen(function* () {
				const browser = yield* Schema.decodeEffect(EntityBrowserSavedViewSettings)({
					pageSize: 25,
					sourceName: "entities",
					defaultLayout: "table",
					layouts: ["grid", "table"],
					controls: { search: "search" },
					summary: { image: null, subtitle: null },
					tableColumns: [{ label: "Name", field: "name", displayKind: "text" }],
					subject: {
						entityAlias: "entity",
						schemas: [{ slug: "record", owner: { kind: "plugin", pluginId: "plugin-a" } }],
					},
					addAction: {
						type: "provider-search",
						schema: { slug: "record", owner: { kind: "plugin", pluginId: "plugin-a" } },
						library: {
							entryEvent: null,
							librarySchemaSlug: "fixture-library",
							relationshipSlug: "in-fixture-library",
						},
					},
				});
				const resultsInput = {
					pageSize: 50,
					sourceName: "events",
					rowKeyFields: ["eventId", "sequence"],
					entityLink: { entityIdField: "entityId" },
					columns: [{ label: "Occurred", field: "occurredAt", displayKind: "date" }],
				} as const;
				const results = yield* Schema.decodeEffect(ResultsTableSavedViewSettings)(resultsInput);
				const { pageSize: _pageSize, ...withoutPageSize } = resultsInput;

				expect(browser.layouts).toEqual(["grid", "table"]);
				expect(browser.addAction).toMatchObject({ type: "provider-search" });
				expect(results.rowKeyFields).toEqual(["eventId", "sequence"]);
				expect(results.pageSize).toBe(50);
				expect(
					Result.isFailure(
						Schema.decodeUnknownResult(ResultsTableSavedViewSettings)(withoutPageSize),
					),
				).toBe(true);
				expect(
					Result.isFailure(
						Schema.decodeResult(ResultsTableSavedViewSettings)({ ...resultsInput, pageSize: 0 }),
					),
				).toBe(true);
			}),
		testTimeout,
	);

	it("requires an entity-browser subject and rejects removed provenance fields", () => {
		const { subject: _subject, ...withoutSubject } = browserSettings;
		expect(
			Result.isFailure(Schema.decodeUnknownResult(EntityBrowserSavedViewSettings)(withoutSubject)),
		).toBe(true);
		expect(
			Result.isFailure(
				Schema.decodeUnknownResult(EntityBrowserSavedViewSettings)({
					...browserSettings,
					entityIdField: "id",
				}),
			),
		).toBe(true);
		expect(
			Result.isFailure(
				Schema.decodeUnknownResult(EntityBrowserSavedViewSettings)({
					...browserSettings,
					subject: { ...browserSettings.subject, schemas: [] },
				}),
			),
		).toBe(true);
	});
});
