import { describe, expect, it } from "bun:test";

import { bindPublicationArguments } from "@ryot-io/contract/modules/publications/bindings";
import type { PluginRyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { PluginId } from "@ryot-io/contract/schema/brands";
import { column, field, rows, table } from "@ryot-io/ryotql";
import { Result } from "effect";

import {
	manifestQueryDocument,
	manifestQueryRequest,
	manifestQueryResponse,
	publishedPluginDocument,
} from "./query-document";

const subject = table("entity", "subject");
const names = rows(subject, { fields: [field("name", column(subject, "name"))] });
const declared = (document: PluginRyotQLDocument) => ({
	document,
	title: "Query",
	description: "Query",
	kind: "document" as const,
});
const year = {
	type: "integer",
	description: "Year",
	label: { key: "board.year" },
	validation: { required: true },
} as const;
const heading = {
	type: "string",
	description: "Heading",
	label: { key: "board.heading" },
} as const;
const declarations = {
	"summary.items": declared({ queries: { items: names } }),
	summary: declared({ queries: { items: names, count: names } }),
	yearly: declared({ queries: { items: names }, parameters: { fields: { year, heading } } }),
	zoned: declared({
		queries: { items: names },
		parameters: { fields: { heading: { ...heading, description: "Other" } } },
	}),
	browsed: declared({
		queries: { items: names },
		controls: {
			sort: {
				kind: "browse",
				alias: "subject",
				schemas: [{ slug: "root", owner: { kind: "kernel" } }],
			},
		},
	}),
};
const publish = (definition: Parameters<typeof publishedPluginDocument>[2]) =>
	publishedPluginDocument(PluginId.make("board"), declarations, definition).document;
const manifestQueries = (document: ReturnType<typeof publish>) => Object.keys(document.queries);
const keys = (...manifestQueryNames: ReadonlyArray<keyof typeof declarations>) =>
	manifestQueryNames.flatMap((name) =>
		Object.keys(declarations[name].document.queries).map((query) => JSON.stringify([name, query])),
	);

const publishScripts = (fields: NonNullable<PluginRyotQLDocument["parameters"]>["fields"]) =>
	publishedPluginDocument(
		PluginId.make("board"),
		{
			...declarations,
			yields: {
				kind: "script",
				title: "Yields",
				scriptSlug: "yields",
				description: "Yields",
				parameters: { fields },
				result: { totals: { type: "object" } },
			},
		},
		{ mode: "live", arguments: { year: 2024 }, visitorParameters: ["heading"] },
	);

describe("published plugin documents", () => {
	it("keeps only manifest queries visitors can run", () => {
		const unbound = publish({ mode: "live", arguments: {}, visitorParameters: [] });
		expect(manifestQueries(unbound)).toEqual(keys("summary", "summary.items", "zoned"));
		expect(
			manifestQueries(publish({ mode: "live", arguments: {}, visitorParameters: ["year"] })),
		).toEqual(keys("summary", "summary.items", "yearly"));
		expect(
			manifestQueries(publish({ arguments: {}, mode: "snapshot", visitorParameters: ["year"] })),
		).toEqual(keys("summary", "summary.items", "zoned"));
	});

	it("binds owner arguments against the runnable queries' parameters", () => {
		const definition = { visitorParameters: [], mode: "snapshot" as const };
		const bound = publish({ ...definition, arguments: { year: 2024 } });
		expect(
			Result.getOrThrow(
				bindPublicationArguments(bound.parameters, { ...definition, arguments: { year: 2024 } }),
			),
		).toEqual({ year: 2024 });
		expect(
			Result.isFailure(
				bindPublicationArguments(bound.parameters, { ...definition, arguments: { year: "soon" } }),
			),
		).toBe(true);
	});

	it("judges each manifest query by its own parameters and rules", () => {
		const strict = {
			type: "boolean",
			description: "Strict",
			label: { key: "board.strict" },
		} as const;
		const own = {
			flagged: declared({ queries: { items: names }, parameters: { fields: { strict } } }),
			ruled: declared({
				queries: { items: names },
				parameters: {
					fields: { strict, heading },
					rules: [
						{
							path: ["heading"],
							kind: "validation",
							validation: { required: true },
							when: { value: true, operator: "eq", path: ["strict"] },
						},
					],
				},
			}),
		};
		const runnable = (values: Readonly<Record<string, string | boolean>>) =>
			Object.keys(
				publishedPluginDocument(PluginId.make("board"), own, {
					mode: "live",
					arguments: values,
					visitorParameters: [],
				}).document.queries,
			);
		const flagged = JSON.stringify(["flagged", "items"]);
		const ruled = JSON.stringify(["ruled", "items"]);
		expect(runnable({ strict: false })).toEqual([flagged, ruled]);
		expect(runnable({ strict: true })).toEqual([flagged]);
		expect(runnable({ strict: true, heading: "Totals" })).toEqual([flagged, ruled]);
	});

	it("applies the same parameter rule to the queries scripts compute", () => {
		const runnable = publishScripts({ year, heading });
		expect(Object.keys(runnable.scripts)).toEqual(["yields"]);
		expect(runnable.scripts["yields"]?.scriptSlug).toBe("yields");
		expect(Object.keys(runnable.document.queries)).toEqual(
			keys("summary", "summary.items", "yearly"),
		);
		expect(Object.keys(runnable.document.parameters.fields)).toEqual(["year", "heading"]);
		expect(publishScripts({ heading: { ...heading, description: "Other" } }).scripts).toEqual({});
		expect(publishScripts({ year: { ...year, type: "string" } }).scripts).toEqual({});
	});

	it("addresses one manifest query's queries by their own names, even with dotted names", () => {
		const document = publish({ mode: "live", arguments: {}, visitorParameters: [] });
		expect(Object.keys(manifestQueryDocument(document, "summary")?.queries ?? {})).toEqual([
			'["summary","items"]',
			'["summary","count"]',
		]);
		expect(manifestQueryDocument(document, "items")).toBeNull();
		expect(manifestQueryDocument(document, "yearly")).toBeNull();
		const request = manifestQueryRequest(
			{ sort: "name", pages: { items: { limit: 2 } } },
			"summary",
		);
		expect(request).toEqual({ sort: "name", pages: { '["summary","items"]': { limit: 2 } } });
		const result = { type: "aggregate", items: [{ count: 2 }] } as const;
		const other = { items: [], type: "aggregate" } as const;
		expect(
			manifestQueryResponse(
				{ data: { '["summary","count"]': result, '["summary.items","items"]': other } },
				"summary",
			),
		).toEqual({ data: { count: result } });
	});
});
