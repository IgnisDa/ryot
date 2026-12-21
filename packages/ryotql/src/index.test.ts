import { describe, expect, it } from "bun:test";

import { Result, Schema } from "effect";

import type { Recipe } from "./index";
import {
	ascending,
	column,
	defineQueryContract,
	defineRecipe,
	literal,
	selectedAggregate,
	selectedField,
	selectedInclude,
	selectedMeasure,
	selectedOptionalRow,
	selectedRow,
	selectedRows,
	selectedRowsSource,
	table,
} from "./index";

const contractResponse = (items: ReadonlyArray<unknown>) => ({
	data: {
		totals: { items, type: "rows", pageInfo: { limit: 20, hasMore: true, nextCursor: "next" } },
	},
});

describe("RyotQL builders", () => {
	it("compiles selected rows from object keys and decodes plain values and codecs", () => {
		const entity = table("entity", "entity");
		const EntityId = Schema.String.pipe(Schema.brand("EntityId"));
		const query = selectedRows(entity, {
			limit: 1,
			selection: {
				entityId: selectedField(column(entity, "id"), EntityId),
				score: selectedField(column(entity, "score"), Schema.FiniteFromString),
			},
		});
		const result = query.decodeResult({
			type: "rows",
			items: [{ score: "42", entityId: "entity-1" }],
			pageInfo: { limit: 1, hasMore: false, nextCursor: null },
		});

		expect(query.document.output.fields).toEqual([
			{ key: "entityId", expr: column(entity, "id") },
			{ key: "score", expr: column(entity, "score") },
		]);
		expect(Result.getOrThrow(result)).toEqual<unknown>({
			items: [{ score: 42, entityId: "entity-1" }],
			pageInfo: { limit: 1, hasMore: false, nextCursor: null },
		});
	});

	it("decodes standalone source rows like query rows with transforms and recursive includes", () => {
		const entity = table("entity", "presentation");
		const child = table("entity", "child");
		const leaf = table("entity", "leaf");
		const source = selectedRowsSource(entity, {
			selection: { score: selectedField(column(entity, "score"), Schema.FiniteFromString) },
			include: {
				children: selectedInclude(child, {
					limit: 2,
					orderBy: [ascending(column(child, "id"))],
					selection: { childId: selectedField(column(child, "id"), Schema.String) },
					include: {
						leaves: selectedInclude(leaf, {
							limit: 3,
							orderBy: [ascending(column(leaf, "id"))],
							selection: { value: selectedField(column(leaf, "value"), Schema.FiniteFromString) },
						}),
					},
				}),
			},
		});
		const row = {
			score: "42",
			unselected: "ignored",
			children: {
				pageInfo: { limit: 2, hasMore: true },
				items: [
					{
						childId: "child-1",
						leaves: { items: [{ value: "3" }], pageInfo: { limit: 3, hasMore: false } },
					},
				],
			},
		};
		const query = source.query();
		const decoded = Result.getOrThrow(source.decode(row));

		expect(source.include).toEqual(
			query.document.output.type === "rows" ? query.document.output.include : undefined,
		);
		expect(source.include).toMatchObject([
			{
				key: "children",
				fields: [{ key: "childId" }],
				include: [{ key: "leaves", fields: [{ key: "value" }] }],
			},
		]);
		expect(decoded).toEqual({
			score: 42,
			children: {
				pageInfo: { limit: 2, hasMore: true },
				items: [
					{
						childId: "child-1",
						leaves: { items: [{ value: 3 }], pageInfo: { limit: 3, hasMore: false } },
					},
				],
			},
		});
		expect(
			Result.getOrThrow(
				query.decodeResult({
					type: "rows",
					items: [row],
					pageInfo: { limit: 20, hasMore: false, nextCursor: null },
				}),
			).items,
		).toEqual([decoded]);
	});

	it.each([
		{ row: null, message: "RyotQL row is malformed" },
		{ row: [], message: "RyotQL row is malformed" },
		{ row: {}, message: "RyotQL row is missing selected field 'score'" },
		{ row: { score: undefined }, message: "RyotQL row is missing selected field 'score'" },
		{ row: { score: "bad" }, message: "RyotQL field 'score' is malformed" },
		{ row: { score: null }, message: "RyotQL row is missing selected include 'children'" },
		{ row: { score: "2", children: null }, message: "RyotQL include result is malformed" },
		{
			row: { score: "2", children: { items: [] } },
			message: "RyotQL include pageInfo is malformed",
		},
		{
			message: "RyotQL row is missing selected field 'childId'",
			row: { score: "2", children: { items: [{}], pageInfo: { limit: 1, hasMore: false } } },
		},
	])("rejects malformed source rows with the query decoder error: $message", ({ row, message }) => {
		const entity = table("entity", "presentation");
		const source = selectedRowsSource(entity, {
			selection: {
				score: selectedField(column(entity, "score"), Schema.NullOr(Schema.FiniteFromString)),
			},
			include: {
				children: selectedInclude(entity, {
					limit: 1,
					orderBy: [ascending(column(entity, "id"))],
					selection: { childId: selectedField(column(entity, "id"), Schema.String) },
				}),
			},
		});
		const decoded = source.decode(row);
		expect(decoded).toMatchObject({ _tag: "Failure", failure: { message } });
		expect(
			source
				.query()
				.decodeResult({
					type: "rows",
					items: [row],
					pageInfo: { limit: 20, hasMore: false, nextCursor: null },
				}),
		).toEqual<unknown>(decoded);
	});

	it("defaults recipe success to decoded queries without a mapper", () => {
		const entity = table("entity", "entity");
		const recipe = defineRecipe({
			queries: {
				entities: selectedRows(entity, {
					selection: { id: selectedField(column(entity, "id"), Schema.String) },
				}),
			},
		});
		const success = Result.getOrThrow(
			recipe.decode({
				data: {
					entities: {
						type: "rows",
						items: [{ id: "entity-1" }],
						pageInfo: { limit: 20, hasMore: false, nextCursor: null },
					},
				},
			}),
		);

		expect(success.entities.items[0]?.id).toBe("entity-1");
	});

	it("decodes each named query of a computed query contract with its row schema", () => {
		const contract = defineQueryContract({
			result: { totals: Schema.Struct({ kind: Schema.String, count: Schema.FiniteFromString }) },
		});

		expect(contract.parameters).toEqual({ fields: {} });
		expect(
			Result.getOrThrow(contract.decode(contractResponse([{ count: "2", kind: "book" }]))),
		).toEqual({
			totals: {
				items: [{ count: 2, kind: "book" }],
				pageInfo: { limit: 20, hasMore: true, nextCursor: "next" },
			},
		});
		expect(contract.decode(contractResponse([{ kind: "book" }]))).toMatchObject({
			_tag: "Failure",
			failure: {
				message: "RyotQL query 'totals' is malformed: RyotQL field 'totals row' is malformed",
			},
		});
		expect(contract.decode({ data: {} })).toMatchObject({
			_tag: "Failure",
			failure: { message: "RyotQL response is missing named query 'totals'" },
		});
	});

	it("decodes required and optional row cardinality and rejects extra or wrong results", () => {
		const entity = table("entity", "entity");
		const selection = { id: selectedField(column(entity, "id"), Schema.String) };
		const required = selectedRow(entity, { selection });
		const optional = selectedOptionalRow(entity, { selection });
		const pageInfo = { limit: 2, hasMore: false, nextCursor: null };

		expect(required.document.output).toMatchObject({ pagination: { limit: 2 } });
		expect(
			Result.getOrThrow(
				required.decodeResult({ pageInfo, type: "rows", items: [{ id: "entity-1" }] }),
			),
		).toEqual({ id: "entity-1" });
		expect(
			Result.getOrThrow(optional.decodeResult({ pageInfo, items: [], type: "rows" })),
		).toBeUndefined();
		expect(Result.isFailure(required.decodeResult({ pageInfo, items: [], type: "rows" }))).toBe(
			true,
		);
		expect(
			Result.isFailure(
				optional.decodeResult({ pageInfo, type: "rows", items: [{ id: "1" }, { id: "2" }] }),
			),
		).toBe(true);
		expect(Result.isFailure(required.decodeResult({ items: [], type: "aggregate" }))).toBe(true);
	});

	it("decodes grouped and required ungrouped selected aggregates", () => {
		const entity = table("entity", "entity");
		const grouped = selectedAggregate(entity, {
			groupBy: { status: selectedField(column(entity, "status"), Schema.String) },
			measures: { count: selectedMeasure({ function: "count" }, Schema.FiniteFromString) },
		});
		const countQuery = selectedAggregate(entity, {
			measures: { count: selectedMeasure({ function: "count" }, Schema.Finite) },
		});

		expect(grouped.document.output).toMatchObject({
			groupBy: [{ key: "status" }],
			measures: [{ key: "count", aggregation: { function: "count" } }],
		});
		expect(
			Result.getOrThrow(
				grouped.decodeResult({
					type: "aggregate",
					items: [{ count: "2", status: "active" }],
					pageInfo: { limit: 20, hasMore: false, nextCursor: null },
				}),
			),
		).toEqual({
			items: [{ count: 2, status: "active" }],
			pageInfo: { limit: 20, hasMore: false, nextCursor: null },
		});
		expect(
			Result.getOrThrow(
				grouped.decodeResult({
					items: [],
					type: "aggregate",
					pageInfo: { limit: 20, hasMore: true, nextCursor: "next" },
				}),
			).pageInfo.nextCursor,
		).toBe("next");
		expect(
			Result.getOrThrow(countQuery.decodeResult({ type: "aggregate", items: [{ count: 3 }] })),
		).toEqual({ count: 3 });
		expect(Result.isFailure(countQuery.decodeResult({ items: [], type: "aggregate" }))).toBe(true);
	});

	it("decodes multiple named queries and infers static recipe success", () => {
		const entity = table("entity", "entity");
		const recipe = defineRecipe({
			map: ({ count: countResult, first: firstResult }) =>
				Result.succeed({ count: countResult.count, firstId: firstResult?.id }),
			queries: {
				first: selectedOptionalRow(entity, {
					selection: { id: selectedField(column(entity, "id"), Schema.String) },
				}),
				count: selectedAggregate(entity, {
					measures: { count: selectedMeasure({ function: "count" }, Schema.Finite) },
				}),
			},
		});
		const success = Result.getOrThrow(
			recipe.decode({
				data: {
					count: { type: "aggregate", items: [{ count: 1 }] },
					first: {
						type: "rows",
						items: [{ id: "entity-1" }],
						pageInfo: { limit: 2, hasMore: false, nextCursor: null },
					},
				},
			}),
		) satisfies Recipe.Success<typeof recipe>;

		expect(success).toEqual({ count: 1, firstId: "entity-1" });
		expect(Result.isFailure(recipe.decode({ data: { count: {} } }))).toBe(true);
	});

	it("rejects non-finite literal numbers", () => {
		expect(() => literal(Number.POSITIVE_INFINITY)).toThrow(
			"RyotQL literals require finite numbers",
		);
		expect(() => literal({ nested: [1, Number.NaN] })).toThrow(
			"RyotQL literals require finite numbers",
		);
	});
});
