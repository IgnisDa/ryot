import { expect, it } from "bun:test";

import type {
	Join,
	NamedQuery,
	Predicate,
	ScalarExpression,
} from "@ryot-io/contract/modules/ryotql/authored";
import { assert } from "@ryot-io/testing/assert";

import { validateAuthoredFixture } from "./fixture.test-support";
import { aggregateDeferral, groupedAggregateResumable } from "./grouped-aggregates";
import {
	aggregate,
	column,
	concat,
	document,
	eq,
	field,
	groupAscending,
	join,
	literal,
	measure,
	table,
} from "./index";

const access = { type: "user", audience: "plugin", accessClass: "standard" } as const;
const rollup = table("rollup", "rollup");
const item = table("entity", "item");
const itemKey = column(rollup, "dimension2");

const validated = (query: NamedQuery) => {
	const result = validateAuthoredFixture(document({ query }), access);
	assert(result.value !== null, result.error ?? "invalid document");
	const expanded = result.value.queries["query"];
	assert(expanded?.output.type === "aggregate");
	return { ...expanded, output: expanded.output };
};

const grouped = (input: {
	readonly limit?: number;
	readonly where?: Predicate;
	readonly joins?: readonly [Join, ...Join[]];
	readonly groupBy?: readonly ScalarExpression[];
}) =>
	validated(
		aggregate(rollup, {
			limit: input.limit,
			where: input.where,
			orderBy: [groupAscending("g0")],
			joins: input.joins ?? [join("left", item, eq(column(item, "id"), itemKey))],
			measures: [measure("total", { function: "sum", expr: column(rollup, "measure1") })],
			groupBy: (input.groupBy ?? [itemKey, column(item, "name")]).map((expr, index) =>
				field(`g${index}`, expr),
			),
		}),
	);

it("defers a left join matched on its full primary key by a group when only groups read it", () => {
	expect(aggregateDeferral(grouped({}))).toEqual({
		groups: new Set([1]),
		joins: [{ alias: "item", keys: [{ group: 0, field: "id", value: itemKey }] }],
	});
	for (const input of [
		{ joins: [join("inner", item, eq(column(item, "id"), itemKey))] as const },
		{ joins: [join("left", item, eq(column(item, "name"), itemKey))] as const },
		{ joins: [join("left", item, eq(column(item, "id"), column(rollup, "dimension1")))] as const },
		{ where: eq(column(item, "name"), literal("Item")) },
		{ groupBy: [itemKey, concat(column(item, "name"), column(rollup, "dimension1"))] },
		{ groupBy: [itemKey] },
		{
			groupBy: [column(item, "name")],
			joins: [join("left", item, eq(column(item, "id"), literal("item-1")))] as const,
		},
	]) {
		expect(aggregateDeferral(grouped(input))).toBeUndefined();
	}
});

it("resumes grouped aggregates whose groups are scalar or joined after grouping", () => {
	expect(groupedAggregateResumable(grouped({ limit: 10 }))).toBe(true);
	expect(
		groupedAggregateResumable(
			grouped({ limit: 10, groupBy: [itemKey, column(item, "properties")] }),
		),
	).toBe(true);
});

it("neither resumes nor accepts a limit on a grouped aggregate with a JSON group", () => {
	const unresumable = {
		groupBy: [itemKey, column(item, "properties")],
		joins: [join("inner", item, eq(column(item, "id"), itemKey))] as const,
	};
	expect(groupedAggregateResumable(grouped(unresumable))).toBe(false);
	expect(
		validateAuthoredFixture(
			document({
				query: aggregate(rollup, {
					limit: 10,
					joins: unresumable.joins,
					orderBy: [groupAscending("g0")],
					measures: [measure("total", { function: "count" })],
					groupBy: unresumable.groupBy.map((expr, index) => field(`g${index}`, expr)),
				}),
			}),
			access,
		).error,
	).toBe(
		"Query 'query': A grouped aggregate with a group a cursor cannot hold must not declare a limit",
	);
});
