import { describe, expect, it } from "bun:test";

import { Result, Schema } from "effect";

import type { Recipe } from "./index";
import {
	ascending,
	column,
	defineQueryContract,
	defineRecipe,
	document,
	eq,
	field,
	include,
	join,
	literal,
	rows,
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

const schemaRecipe = (input: { readonly entitySchemaSlug: string }) => {
	const entity = table("entity", "entity");
	return defineRecipe({
		map: () => Result.succeed(input.entitySchemaSlug),
		queries: {
			entities: selectedRows(entity, {
				selection: { id: selectedField(column(entity, "id"), Schema.String) },
				where: eq(column(entity, "entitySchemaSlug"), literal(input.entitySchemaSlug)),
			}),
		},
	});
};

const contractResponse = (items: ReadonlyArray<unknown>) => ({
	data: {
		totals: { items, type: "rows", pageInfo: { limit: 20, hasMore: true, nextCursor: "next" } },
	},
});

describe("RyotQL builders", () => {
	it("builds serializable named rows with defaults and omitted optional fields", () => {
		const entity = table("entity", "entity");

		expect(
			document({ entities: rows(entity, { fields: [field("id", column(entity, "id"))] }) }),
		).toEqual({
			queries: {
				entities: {
					from: { table: "entity", alias: "entity" },
					output: {
						type: "rows",
						pagination: { limit: 20 },
						fields: [{ key: "id", expr: { field: "id", type: "column", tableAlias: "entity" } }],
						orderBy: [
							{ direction: "asc", expr: { field: "id", type: "column", tableAlias: "entity" } },
						],
					},
				},
			},
		});
	});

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

	it("supports recipes constructed from structural inputs", () => {
		const prepared = schemaRecipe({ entitySchemaSlug: "course" });

		expect(prepared.document).toMatchObject({
			queries: { entities: { where: { right: { value: "course" } } } },
		});
		const success = Result.getOrThrow(
			prepared.decode({
				data: {
					entities: {
						type: "rows",
						items: [{ id: "entity-1" }],
						pageInfo: { limit: 20, hasMore: false, nextCursor: null },
					},
				},
			}),
		) satisfies Recipe.Success<typeof prepared>;
		expect(success).toBe("course");
	});

	it.each([undefined, {}])("omits absent or empty source includes: %j", (includes) => {
		const entity = table("entity", "presentation");
		const source = selectedRowsSource(entity, {
			include: includes,
			selection: {
				entityId: selectedField(column(entity, "id"), Schema.String),
				score: selectedField(column(entity, "score"), Schema.NullOr(Schema.FiniteFromString)),
			},
		});
		const where = eq(column(entity, "id"), literal("entity-1"));
		const orderBy = [ascending(column(entity, "score"))];
		const query = source.query({ where, orderBy, limit: 7 });

		expect(source.include).toBeUndefined();
		expect(source.fields).toEqual([
			{ key: "entityId", expr: column(entity, "id") },
			{ key: "score", expr: column(entity, "score") },
		]);
		expect(query.document).toEqual({
			where,
			from: entity,
			output: { orderBy, type: "rows", fields: source.fields, pagination: { limit: 7 } },
		});
		expect(source.query().document.output).toMatchObject({ pagination: { limit: 20 } });
		expect(Result.getOrThrow(source.decode({ score: null, entityId: "entity-1" }))).toEqual({
			score: null,
			entityId: "entity-1",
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

	it("names the query whose result a recipe cannot decode", () => {
		const entity = table("entity", "entity");
		const recipe = defineRecipe({
			queries: {
				group: selectedOptionalRow(entity, {
					orderBy: [ascending(column(entity, "id"))],
					selection: { id: selectedField(column(entity, "id"), Schema.String) },
				}),
			},
		});

		expect(
			recipe.decode({
				data: {
					group: {
						type: "rows",
						items: [{ id: "group-1" }, { id: "group-2" }],
						pageInfo: { limit: 2, hasMore: false, nextCursor: null },
					},
				},
			}),
		).toMatchObject({
			_tag: "Failure",
			failure: {
				message: "RyotQL query 'group' is malformed: RyotQL row query returned more than one row",
			},
		});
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

	it("rejects missing and malformed selected fields", () => {
		const entity = table("entity", "entity");
		const query = selectedRows(entity, {
			selection: { entityId: selectedField(column(entity, "id"), Schema.String) },
		});
		const pageInfo = { limit: 1, hasMore: false, nextCursor: null };

		expect(Result.isFailure(query.decodeResult({ pageInfo, items: [{}], type: "rows" }))).toBe(
			true,
		);
		expect(
			Result.isFailure(query.decodeResult({ pageInfo, type: "rows", items: [{ entityId: 1 }] })),
		).toBe(true);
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

	it("derives and recursively decodes typed includes", () => {
		const entity = table("entity", "entity");
		const child = table("entity", "child");
		const leaf = table("entity", "leaf");
		const leaves = selectedInclude(leaf, {
			limit: 2,
			orderBy: [ascending(column(leaf, "id"))],
			selection: { label: selectedField(column(leaf, "name"), Schema.String) },
		});
		const children = selectedInclude(child, {
			limit: 2,
			include: { leaves },
			orderBy: [ascending(column(child, "id"))],
			selection: { id: selectedField(column(child, "id"), Schema.String) },
		});
		const query = selectedRows(entity, {
			include: { children },
			selection: { id: selectedField(column(entity, "id"), Schema.String) },
		});
		const decoded = Result.getOrThrow(
			query.decodeResult({
				type: "rows",
				pageInfo: { limit: 20, hasMore: false, nextCursor: null },
				items: [
					{
						id: "parent",
						children: {
							pageInfo: { limit: 2, hasMore: false },
							items: [
								{
									id: "child",
									leaves: { items: [{ label: "Leaf" }], pageInfo: { limit: 2, hasMore: false } },
								},
							],
						},
					},
				],
			}),
		);

		expect(query.document.output.include?.[0]).toMatchObject({
			key: "children",
			fields: [{ key: "id" }],
			include: [{ key: "leaves", fields: [{ key: "label" }] }],
		});
		expect(decoded.items[0]?.children.items[0]?.leaves.items[0]?.label).toBe("Leaf");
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

	it("decodes an empty static recipe", () => {
		const recipe = defineRecipe({ queries: {} });
		expect(recipe.document).toMatchObject({ queries: {} });
		expect(Result.getOrThrow(recipe.decode({ data: {} }))).toEqual({});
	});

	it("preserves table aliases in expressions and explicit rows options", () => {
		const entity = table("entity", "collection");
		const query = rows(entity, {
			limit: 7,
			orderBy: [ascending(column(entity, "name"))],
			fields: [field("name", column(entity, "name"))],
			where: eq(column(entity, "entitySchemaSlug"), literal("collection")),
		});

		expect(query).toMatchObject({
			output: { pagination: { limit: 7 } },
			where: { right: { value: "collection" }, left: { tableAlias: "collection" } },
		});
	});

	it("rejects non-finite literal numbers", () => {
		expect(() => literal(Number.POSITIVE_INFINITY)).toThrow(
			"RyotQL literals require finite numbers",
		);
		expect(() => literal({ nested: [1, Number.NaN] })).toThrow(
			"RyotQL literals require finite numbers",
		);
	});

	it("builds joined correlated includes and omits absent options", () => {
		const course = table("entity", "course");
		const courseModule = table("relationship", "courseModule");
		const module = table("entity", "module");
		const modules = include(courseModule, {
			limit: 2,
			key: "modules",
			orderBy: [ascending(column(module, "name"))],
			fields: [field("name", column(module, "name"))],
			where: eq(column(courseModule, "sourceEntityId"), column(course, "id")),
			joins: [
				join("inner", module, eq(column(courseModule, "targetEntityId"), column(module, "id"))),
			],
		});

		expect(rows(course, { fields: [], include: [modules] })).toMatchObject({
			output: {
				include: [
					{
						limit: 2,
						key: "modules",
						from: { table: "relationship", alias: "courseModule" },
						joins: [{ type: "inner", table: { table: "entity", alias: "module" } }],
					},
				],
			},
		});
		expect(
			include(module, {
				limit: 1,
				fields: [],
				key: "empty",
				orderBy: [ascending(column(module, "id"))],
			}),
		).not.toHaveProperty("joins");
	});
});
