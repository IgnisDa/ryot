import { describe, expect, it } from "bun:test";

import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { entityBrowserFields } from "@ryot-io/contract/modules/saved-views/entity-browser-fields";
import { storedValidationBranches } from "@ryot-io/ryotql-recipes/stored-validation";
import { Result } from "effect";

import { prepareSavedViewDocument } from "./saved-view-queries";

const renderer = { kind: "kernel", name: "entity-browser" } as const;
const settings = {
	pageSize: 20,
	layouts: ["grid"],
	tableColumns: null,
	sourceName: "items",
	defaultLayout: "grid",
	summary: { image: null, subtitle: null },
	subject: { entityAlias: "subject", schemas: [{ slug: "root", owner: { kind: "kernel" } }] },
} as const;
const query = {
	from: { table: "entity", alias: "subject" },
	output: {
		orderBy: [],
		type: "rows",
		pagination: { limit: 20 },
		fields: [{ key: "name", expr: { field: "name", type: "column", tableAlias: "subject" } }],
	},
} as const;
const document: RyotQLDocument = { queries: { items: query, librarySearch: query } };

describe("server-derived saved selections", () => {
	it("adds provenance to authored selections without persisting alternate results", () => {
		const derived = Result.getOrThrow(prepareSavedViewDocument(renderer, settings, document));
		expect(Object.keys(derived.queries)).toEqual(["items", "librarySearch"]);
		const items = derived.queries["items"];
		expect(
			items?.output.type === "rows"
				? items.output.fields.flatMap((field) => ("key" in field ? [field.key] : []))
				: [],
		).toEqual([
			"name",
			entityBrowserFields.id,
			entityBrowserFields.name,
			entityBrowserFields.restriction,
			entityBrowserFields.owner,
			entityBrowserFields.schema,
			entityBrowserFields.population,
			entityBrowserFields.translation,
		]);
	});

	it("rejects authored fields that spoof browser provenance", () => {
		const reserved: RyotQLDocument = {
			queries: {
				items: {
					...query,
					output: {
						...query.output,
						fields: [{ key: entityBrowserFields.id, expr: { type: "literal", value: "spoofed" } }],
					},
				},
			},
		};
		expect(Result.isFailure(prepareSavedViewDocument(renderer, settings, reserved))).toBe(true);
	});

	it("checks the library search subject independently of the primary projection", () => {
		const derived = Result.getOrThrow(
			prepareSavedViewDocument(renderer, settings, {
				queries: {
					items: query,
					librarySearch: { ...query, from: { alias: "other", table: "entity" } },
				},
			}),
		);
		expect(Result.isFailure(storedValidationBranches(derived, []))).toBe(true);
	});
});
