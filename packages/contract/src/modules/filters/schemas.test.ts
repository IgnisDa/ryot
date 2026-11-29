import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Result, Schema } from "effect";

import {
	EntityBrowserSavedViewSettings,
	ResultsTableSavedViewSettings,
} from "../saved-views/schemas";
import { AuthoredFilterField, Filter, FilterField } from "./schemas";

const decodes = <A, I>(schema: Schema.Codec<A, I>, value: unknown) =>
	Result.isSuccess(Schema.decodeUnknownResult(schema)(value));

describe("filter schemas", () => {
	it.effect(
		"decodes nested and, or and not trees",
		() =>
			Effect.gen(function* () {
				const filter = {
					type: "and",
					filters: [
						{ field: "level", operator: "anyOf", values: ["beginner"] },
						{
							type: "or",
							filters: [
								{ type: "not", filter: { field: "name", value: "note", operator: "contains" } },
								{ days: 7, field: "added", operator: "withinLastDays" },
							],
						},
					],
				};
				expect(yield* Schema.decodeEffect(Filter)(filter)).toEqual<unknown>(filter);
			}),
		testTimeout,
	);

	it("rejects operators paired with the wrong value shape", () => {
		for (const rule of [
			{ values: [], field: "level", operator: "anyOf" },
			{ field: "level", operator: "anyOf", value: "beginner" },
			{ value: "3", field: "count", operator: "gte" },
			{ min: 1, field: "count", operator: "between" },
			{ field: "added", operator: "before", value: "not-a-date" },
			{ days: 0, field: "added", operator: "withinLastDays" },
			{ value: "x", field: "name", operator: "unknown" },
			{ type: "and", filters: [{ values: ["x"], field: "level", operator: "isTrue" }] },
		]) {
			expect(decodes(Filter, rule)).toBe(false);
		}
	});

	it("requires choices for enum value fields and forbids them otherwise", () => {
		const base = { key: "level", kind: "value", label: "Level", field: "level" };
		const choices = [{ value: "beginner", label: "Beginner" }];
		expect(decodes(FilterField, { ...base, choices, type: "enum" })).toBe(true);
		expect(decodes(FilterField, { ...base, type: "enum" })).toBe(false);
		expect(decodes(FilterField, { ...base, choices: [], type: "enum-list" })).toBe(false);
		expect(decodes(FilterField, { ...base, type: "text" })).toBe(true);
		expect(decodes(FilterField, { ...base, choices, type: "text" })).toBe(false);
	});

	it("decodes relationship fields with plugin and authored owners", () => {
		const base = { key: "tags", label: "Tags", kind: "relationship", direction: "outgoing" };
		expect(
			decodes(FilterField, {
				...base,
				relationship: { slug: "tagged", owner: { kind: "plugin", pluginId: "plugin-1" } },
			}),
		).toBe(true);
		expect(
			decodes(AuthoredFilterField, {
				...base,
				relationship: { slug: "tagged", owner: { kind: "self" } },
			}),
		).toBe(true);
		expect(
			decodes(FilterField, { ...base, relationship: { slug: "tagged", owner: { kind: "self" } } }),
		).toBe(false);
	});

	it("declares renderer controls without accepting embedded filter field definitions", () => {
		const table = {
			pageSize: 10,
			entityLink: null,
			sourceName: "rows",
			rowKeyFields: ["id"],
			columns: [{ label: "Id", field: "id", displayKind: "text" }],
		};
		const field = { key: "id", label: "Id", field: "id", type: "text", kind: "value" };
		expect(decodes(ResultsTableSavedViewSettings, table)).toBe(true);
		expect(
			decodes(ResultsTableSavedViewSettings, {
				...table,
				controls: { filter: true, search: "search" },
			}),
		).toBe(true);
		expect(decodes(ResultsTableSavedViewSettings, { ...table, filterFields: [field] })).toBe(false);
		const browser = {
			pageSize: 10,
			addAction: null,
			layouts: ["grid"],
			tableColumns: null,
			sourceName: "rows",
			defaultLayout: "grid",
			summary: { image: null, subtitle: null },
			subject: { entityAlias: "entity", schemas: [{ slug: "item", owner: { kind: "kernel" } }] },
		};
		expect(decodes(EntityBrowserSavedViewSettings, browser)).toBe(true);
		expect(decodes(EntityBrowserSavedViewSettings, { ...browser, filterFields: [field] })).toBe(
			false,
		);
	});
});
