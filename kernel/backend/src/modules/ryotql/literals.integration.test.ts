import { expect } from "bun:test";

import type { NamedQuery, Predicate } from "@ryot-io/contract/modules/ryotql/authored";
import {
	aggregate,
	and,
	ascending,
	castBoolean,
	castNumber,
	column,
	conditional,
	count,
	descending,
	eq,
	field,
	first,
	groupAscending,
	gt,
	inArray,
	include,
	isNotNull,
	isNull,
	jsonPath,
	literal,
	lt,
	measure,
	neq,
	not,
	or,
	rows,
	table,
} from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { layer } from "@voila.dev/effect-bun-test";
import { sql } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { unavailableComputedQueriesLayer } from "./computed.test-support";
import { RyotQLService } from "./service";

const names = ['a,"b"', "NULL", "x\\y", "{c}", "plain", "it's", ""];
const allIds = [...names.map((_, index) => `e${index}`), "e7"];

const seed = Effect.gen(function* () {
	const session = yield* DatabaseSession;
	yield* session.run((db) =>
		Effect.gen(function* () {
			yield* db
				.insert(tables.user)
				.values([{ id: "owner", name: "Owner", email: "owner@example.test" }]);
			yield* db
				.insert(tables.entity)
				.values([
					...names.map((name, index) => ({
						name,
						id: `e${index}`,
						userId: "owner",
						entitySchemaSlug: "root",
						properties: { n: index, b: index % 2 === 0, o: { s: name, k: index } },
					})),
					{
						id: "e7",
						name: "nullish",
						userId: "owner",
						entitySchemaSlug: "root",
						properties: sql`'null'::jsonb`,
					},
				]);
		}),
	);
});

const databaseLayer = Layer.merge(
	RyotQLService.layer.pipe(Layer.provide(unavailableComputedQueriesLayer)),
	Layer.effectDiscard(seed),
).pipe(Layer.provideMerge(isolatedDatabaseLayer("ryotql_literals")));

const entity = table("entity", "entity");
const other = table("entity", "other");
const properties = column(entity, "properties");
const always = eq(literal(1), literal(1));

const execute = Effect.fn(function* (query: NamedQuery) {
	const service = yield* RyotQLService;
	const response = yield* service.executeForUser(
		"owner",
		null,
		"plugin",
		{ source: { kind: "inline", document: { queries: { query } } } },
		"internal",
	);
	const result = response.data["query"];
	assert(result);
	return result.items;
});

const idsWhere = (where: Predicate) =>
	Effect.map(
		execute(
			rows(entity, {
				where,
				orderBy: [ascending(column(entity, "id"))],
				fields: [field("id", column(entity, "id"))],
			}),
		),
		(items) => items.map((item) => item["id"]),
	);

layer(databaseLayer.pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect("matches list members bound as one array parameter of each kind", () =>
		Effect.gen(function* () {
			expect(
				yield* idsWhere(inArray(column(entity, "name"), names.slice(0, 4).map(literal))),
			).toEqual(["e0", "e1", "e2", "e3"]);
			expect(
				yield* idsWhere(inArray(column(entity, "name"), [literal("it's"), literal("")])),
			).toEqual(["e5", "e6"]);
			expect(
				yield* idsWhere(
					inArray(jsonPath(properties, "o"), [
						literal({ k: 1, s: "NULL" }),
						literal({ k: 0, s: 'a,"b"' }),
						literal({ k: 9, s: "x" }),
					]),
				),
			).toEqual(["e0", "e1"]);
			expect(
				yield* idsWhere(inArray(castNumber(jsonPath(properties, "n")), [literal(1), literal(3)])),
			).toEqual(["e1", "e3"]);
			expect(
				yield* idsWhere(inArray(castBoolean(jsonPath(properties, "b")), [literal(false)])),
			).toEqual(["e1", "e3", "e5"]);
			expect(
				yield* idsWhere(not(inArray(column(entity, "name"), [literal("plain"), literal("it's")]))),
			).toEqual(["e0", "e1", "e2", "e3", "e6", "e7"]);
		}),
	);

	test.effect("keeps SQL null semantics for a list holding a null literal", () =>
		Effect.gen(function* () {
			const plainOrNull = inArray(column(entity, "name"), [literal("plain"), literal(null)]);
			expect(yield* idsWhere(plainOrNull)).toEqual(["e4"]);
			expect(yield* idsWhere(not(plainOrNull))).toEqual(allIds.filter((id) => id !== "e4"));
		}),
	);

	test.effect("leaves comparisons with null literals to PostgreSQL", () =>
		Effect.gen(function* () {
			expect(yield* idsWhere(neq(literal(null), literal("x")))).toEqual([]);
			expect(yield* idsWhere(not(eq(literal(null), literal("x"))))).toEqual(allIds);
			expect(yield* idsWhere(inArray(literal("x"), [literal("y"), literal(null)]))).toEqual([]);
		}),
	);

	test.effect("returns the same rows after absorbing constant members of and, or and not", () =>
		Effect.gen(function* () {
			const plain = eq(column(entity, "name"), literal("plain"));
			expect(yield* idsWhere(or(always, plain))).toEqual(allIds);
			expect(yield* idsWhere(and(neq(literal("a"), literal("a")), plain))).toEqual([]);
			expect(yield* idsWhere(and(not(eq(literal(1), literal(2))), plain))).toEqual(["e4"]);
			expect(yield* idsWhere(or(lt(literal(2), literal(1)), plain))).toEqual(["e4"]);
		}),
	);

	test.effect("keeps a conditional with a constant condition and its kind and null handling", () =>
		Effect.gen(function* () {
			expect(yield* idsWhere(isNull(conditional(always, properties, literal(0))))).toEqual(["e7"]);
			expect(
				yield* execute(
					rows(entity, {
						where: eq(column(entity, "id"), literal("e0")),
						fields: [field("value", conditional(always, literal(1), literal("one")))],
					}),
				),
			).toEqual([{ value: 1 }]);
		}),
	);

	test.effect("folds inside first, aggregates, includes and grouped aggregates", () =>
		Effect.gen(function* () {
			expect(
				yield* execute(
					rows(entity, {
						where: eq(column(entity, "id"), literal("e0")),
						include: [
							include(other, {
								limit: 10,
								key: "matches",
								orderBy: [ascending(column(other, "id"))],
								fields: [field("id", column(other, "id"))],
								where: or(
									gt(literal(1), literal(2)),
									inArray(column(other, "name"), [literal("plain"), literal("{c}")]),
								),
							}),
						],
						fields: [
							field(
								"latestPlain",
								first(other, {
									select: column(other, "id"),
									orderBy: [descending(column(other, "id"))],
									where: or(
										eq(literal("a"), literal("b")),
										eq(column(other, "name"), literal("plain")),
									),
								}),
							),
							field(
								"even",
								count(other, {
									where: and(
										always,
										eq(castBoolean(jsonPath(column(other, "properties"), "b")), literal(true)),
									),
								}),
							),
						],
					}),
				),
			).toEqual([
				{
					even: 4,
					latestPlain: "e4",
					matches: { items: [{ id: "e3" }, { id: "e4" }], pageInfo: { limit: 10, hasMore: false } },
				},
			]);
			expect(
				yield* execute(
					aggregate(entity, {
						orderBy: [groupAscending("even")],
						measures: [measure("count", { function: "count" })],
						groupBy: [field("even", castBoolean(jsonPath(properties, "b")))],
						where: and(not(eq(literal(1), literal(2))), isNotNull(jsonPath(properties, "b"))),
					}),
				),
			).toEqual([
				{ count: 3, even: false },
				{ count: 4, even: true },
			]);
		}),
	);
});
