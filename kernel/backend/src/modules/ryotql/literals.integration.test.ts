import { expect } from "bun:test";

import type { NamedQuery, Predicate } from "@ryot-io/contract/modules/ryotql/authored";
import {
	and,
	ascending,
	castBoolean,
	castNumber,
	column,
	conditional,
	eq,
	field,
	inArray,
	isNull,
	jsonPath,
	literal,
	lt,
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
});
