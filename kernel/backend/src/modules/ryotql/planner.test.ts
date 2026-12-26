import { expect } from "bun:test";

import type { NamedQuery } from "@ryot-io/contract/modules/ryotql/authored";
import {
	and,
	castDate,
	castNumber,
	coalesce,
	column,
	count,
	descending,
	document,
	eq,
	field,
	gte,
	join,
	jsonPath,
	literal,
	lt,
	rows,
	sum,
	table,
} from "@ryot-io/ryotql";
import { validateAuthoredFixture } from "@ryot-io/ryotql/fixture.test-support";
import { assert } from "@ryot-io/testing/assert";
import { it } from "@voila.dev/effect-bun-test";

import { planQuery } from "./planner";

const execution = {
	type: "user",
	weekStart: 1,
	language: null,
	userId: "owner",
	audience: "plugin",
	accessClass: "standard",
} as const;

const plan = (query: NamedQuery) => {
	const validated = validateAuthoredFixture(document({ query }), execution);
	assert(validated.value !== null, validated.error ?? "invalid document");
	const expanded = validated.value.queries["query"];
	assert(expanded !== undefined);
	return planQuery(expanded, execution);
};

const root = table("entity", "root");
const event = table("event", "event");
const batch = table("entity", "batch");
const slot = (reference: typeof event) =>
	castNumber(jsonPath(column(reference, "properties"), "slot"));
const range = and(
	gte(column(event, "occurredAt"), castDate(literal("2026-01-01T00:00:00Z"))),
	lt(column(event, "occurredAt"), castDate(literal("2026-02-01T00:00:00Z"))),
);
const correlation = eq(column(event, "entityId"), column(root, "id"));

it("fuses identical correlated query sets into one group per scope, except in join conditions", () => {
	const where = and(correlation, range);
	const score = coalesce(sum(event, slot(event), { where }), literal(0));
	const planned = plan(
		rows(root, {
			orderBy: [descending(score)],
			joins: [join("left", batch, eq(count(event, { where }), literal(1)))],
			fields: [field("score", score), field("count", count(event, { where }))],
		}),
	);
	expect([...planned.groups.values()].map((group) => group.measures.size)).toEqual([2]);
	expect(planned.children.size).toBe(1);
});
