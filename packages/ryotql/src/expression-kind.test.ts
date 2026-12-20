import { expect } from "bun:test";

import type { ScalarExpression, TableReference } from "@ryot-io/contract/modules/ryotql/authored";
import { ScalarExpression as ExecutableScalarExpression } from "@ryot-io/contract/modules/ryotql/language";
import { it } from "@voila.dev/effect-bun-test";
import { Result, Schema } from "effect";

import { getCatalogTable } from "./catalog";
import type { ScalarKind } from "./expression-kind";
import {
	ascending,
	castDate,
	coalesce,
	column,
	conditional,
	eq,
	first,
	jsonArrayFirst,
	jsonElement,
	jsonPath,
	literal,
	maximum,
	table,
} from "./index";
import { expressionKind } from "./validator";

const userAccess = { type: "user", audience: "kernel", accessClass: "standard" } as const;

const view = table("savedView", "v");
const entity = table("entity", "e");
const nested = table("event", "n");

const catalogScope = (...references: readonly TableReference[]) =>
	new Map(
		references.flatMap((reference) => {
			if (!("table" in reference)) {
				return [];
			}
			const catalog = getCatalogTable(reference.table);
			return catalog ? [[reference.alias, { table: catalog, key: reference.table }] as const] : [];
		}),
	);

const scope = catalogScope(entity, view);
const isName = eq(column(entity, "name"), literal("target"));
const firstNested = (select: ScalarExpression) =>
	first(nested, { select, orderBy: [ascending(column(nested, "occurredAt"))] });

it("unifies conditional and coalesced kinds across null and incompatible branches", () => {
	const name = column(entity, "name");
	const order = column(view, "sortOrder");
	const cases: readonly { readonly kind: ScalarKind; readonly expr: ScalarExpression }[] = [
		{ kind: "text", expr: coalesce(literal(null), name) },
		{ kind: "null", expr: coalesce(literal(null), literal(null)) },
		{ kind: "json", expr: coalesce(name, order) },
		{ kind: "text", expr: conditional(isName, name, literal(null)) },
		{ kind: "json", expr: conditional(isName, name, order) },
	];
	for (const { expr, kind } of cases) {
		expect(
			expressionKind(
				Result.getOrThrow(Schema.decodeResult(ExecutableScalarExpression)(expr)),
				scope,
				userAccess,
			),
		).toBe(kind);
	}
});

it("infers a first expression's kind from its selection in the local or outer scope", () => {
	const schedule = jsonPath(column(entity, "properties"), "schedule");
	const startsAt = castDate(jsonPath(jsonElement(), "startsAt"));
	const cases: readonly { readonly kind: ScalarKind; readonly expr: ScalarExpression }[] = [
		{ kind: "date", expr: firstNested(column(nested, "occurredAt")) },
		{ kind: "text", expr: firstNested(column(entity, "name")) },
		{
			kind: "date",
			expr: jsonArrayFirst(schedule, { select: startsAt, orderBy: [ascending(startsAt)] }),
		},
	];
	for (const { expr, kind } of cases) {
		expect(
			expressionKind(
				Result.getOrThrow(Schema.decodeResult(ExecutableScalarExpression)(expr)),
				scope,
				userAccess,
			),
		).toBe(kind);
	}
});

it("leaves unresolvable column kinds undefined", () => {
	const unknownTable = table("unknownTable", "u");
	const unresolved: readonly ScalarExpression[] = [
		column(nested, "occurredAt"),
		column(entity, "unknownField"),
		maximum(nested, column(nested, "unknownField")),
		firstNested(column(nested, "unknownField")),
		first(unknownTable, {
			select: column(unknownTable, "id"),
			orderBy: [ascending(column(entity, "createdAt"))],
		}),
	];
	for (const expr of unresolved) {
		expect(
			expressionKind(
				Result.getOrThrow(Schema.decodeResult(ExecutableScalarExpression)(expr)),
				scope,
				userAccess,
			),
		).toBeUndefined();
	}
});
