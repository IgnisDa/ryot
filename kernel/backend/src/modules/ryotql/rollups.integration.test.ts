import { expect } from "bun:test";

import { PgClient } from "@effect/sql-pg";
import type { NamedQuery, Predicate } from "@ryot-io/contract/modules/ryotql/authored";
import {
	aggregate,
	and,
	castDate,
	column,
	eq,
	field,
	groupAscending,
	gte,
	isNotNull,
	isNull,
	join,
	literal,
	lt,
	measure,
	measureDescending,
	or,
	table,
} from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { derivedFake } from "@ryot-io/testing/fakes";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { isObjectRecord, isUnknownArray } from "@ryot-io/ts-utils/predicates";
import { layer } from "@voila.dev/effect-bun-test";
import { sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { makeAppConfigLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { unavailableComputedQueriesLayer } from "./computed.test-support";
import { RyotQLService } from "./service";

const ROWS = 20000;

const ITEMS = 5000;

class ExecutedStatements extends Context.Service<
	ExecutedStatements,
	{
		readonly plan: (
			matching: (statement: string) => boolean,
			explain: string,
		) => Effect.Effect<ReadonlyArray<unknown>, unknown>;
	}
>()("@ryot-io/kernel-backend/modules/ryotql/rollups.integration.test/ExecutedStatements") {}

const explainingDatabaseLayer = Layer.unwrap(
	Effect.gen(function* () {
		const client = yield* PgClient.PgClient;
		const statements: Array<{ statement: string; params: undefined | ReadonlyArray<unknown> }> = [];
		const unsafe = (statement: string, params?: ReadonlyArray<unknown>) => {
			statements.push({ params, statement });
			return client.unsafe(statement, params);
		};
		const session = yield* DatabaseSession.make.pipe(
			Effect.provideService(PgClient.PgClient, derivedFake(client, { unsafe })),
		);
		return Layer.merge(
			Layer.succeed(DatabaseSession, session),
			Layer.succeed(ExecutedStatements, {
				plan: (matching, explain) => {
					const executed = statements.findLast(({ statement }) => matching(statement));
					assert(executed);
					return Effect.map(
						client.unsafe<{ readonly "QUERY PLAN": unknown }>(
							`explain ${explain} ${executed.statement}`,
							executed.params,
						),
						(planRows) => planRows.map((row) => row["QUERY PLAN"]),
					);
				},
			}),
		);
	}),
);

const seed = Effect.gen(function* () {
	const session = yield* DatabaseSession;
	const run = (statement: ReturnType<typeof sql>) => session.run((db) => db.execute(statement));
	yield* run(sql`insert into "user" (id, name, email) values
		('owner', 'Owner', 'owner@example.test'), ('other', 'Other', 'other@example.test')`);
	yield* run(sql`insert into plugin (id, status, package_id, activation_id) values
		('keyed', 'inactive', 'test/keyed', 'keyed')`);
	yield* run(sql`insert into entity (id, name, user_id, entity_schema_slug)
		select 'item-' || lpad(g::text, 4, '0'), 'Item ' || g, 'owner', 'item'
		from generate_series(1, ${ITEMS}) g
		union all select 'foreign', 'Foreign', 'other', 'item'`);
	yield* run(sql`insert into derived_rollup
			(user_id, plugin_id, subject_entity_id, target_id, rollup, at, day, dimension1, dimension2, measure1)
		select 'owner', 'keyed', 'item-' || lpad((g % ${ITEMS} + 1)::text, 4, '0'),
			'event-' || lpad(g::text, 5, '0'), 'activity', null::timestamptz,
			case when g % 100 = 0 then null else timestamptz '2025-01-01T00:00:00Z' + make_interval(days => g % 730) end,
			'kind-' || g % 3, 'item-' || lpad((g % ${ITEMS} + 1)::text, 4, '0'), (g * 7) % 11
		from generate_series(1, ${ROWS}) g
		union all select 'owner', 'keyed', 'item-0001', 'event-00001', 'other', null,
			timestamptz '2026-01-10T00:00:00Z', 'kind-0', 'item-0001', 1000
		union all select 'other', 'keyed', 'foreign', 'foreign-event', 'activity', null,
			timestamptz '2026-01-10T00:00:00Z', 'kind-0', 'foreign', 1000
		union all select 'owner', 'keyed', 'item-0001', 'sparse-' || g, 'sparse', null, null,
			'kind-' || g % 2, case when g % 4 = 0 then null else 'item-000' || (g % 3 + 1) end, g % 3
		from generate_series(1, 12) g`);
	yield* run(sql`analyze entity, derived_rollup`);
});

const databaseLayer = Layer.merge(
	RyotQLService.layer.pipe(Layer.provide(unavailableComputedQueriesLayer)),
	Layer.effectDiscard(seed),
).pipe(
	Layer.provideMerge(explainingDatabaseLayer),
	Layer.provideMerge(isolatedDatabaseLayer("ryotql_rollups")),
);

const execute = Effect.fn(function* (query: NamedQuery, after?: string) {
	const service = yield* RyotQLService;
	const response = yield* service.executeForUser(
		"owner",
		null,
		"plugin",
		{
			...(after === undefined ? {} : { pages: { query: { after } } }),
			source: { kind: "inline", document: { queries: { query } } },
		},
		"internal",
	);
	const result = response.data["query"];
	assert(result?.type === "aggregate");
	return result;
});

const expected = Effect.fn(function* (statement: ReturnType<typeof sql>) {
	const session = yield* DatabaseSession;
	return yield* session.run((db) =>
		db.execute<Record<string, null | number | string>>(statement, "objects"),
	);
});

const rollup = table("rollup", "rollup");
const item = table("entity", "item");

const activity = and(
	eq(column(rollup, "pluginId"), literal("keyed")),
	eq(column(rollup, "rollup"), literal("activity")),
);

const everyPage = Effect.fn(function* (query: NamedQuery) {
	const items: Array<unknown> = [];
	let after: string | undefined;
	do {
		const page = yield* execute(query, after);
		items.push(...page.items);
		after = page.pageInfo?.nextCursor ?? undefined;
	} while (after !== undefined);
	return items;
});

const ranking = (type: "left" | "inner") =>
	aggregate(rollup, {
		limit: 3,
		where: activity,
		orderBy: [measureDescending("total"), groupAscending("entityId")],
		joins: [join(type, item, eq(column(item, "id"), column(rollup, "dimension2")))],
		measures: [measure("total", { function: "sum", expr: column(rollup, "measure1") })],
		groupBy: [
			field("entityId", column(rollup, "dimension2")),
			field("kind", column(rollup, "dimension1")),
			field("name", column(item, "name")),
		],
	});

/** Rows a plan read from `relation`, summed over the loops of every node that scanned it. */
const scannedRows = (node: unknown, relation: string): number => {
	if (!isObjectRecord(node)) {
		return 0;
	}
	const own =
		node["Relation Name"] === relation
			? Number(node["Actual Rows"]) * Number(node["Actual Loops"])
			: 0;
	const children = isUnknownArray(node["Plans"]) ? node["Plans"] : [];
	return own + children.reduce<number>((sum, child) => sum + scannedRows(child, relation), 0);
};

layer(databaseLayer.pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect(
		"reads only the caller's rollup rows and filters a period through the day index",
		() =>
			Effect.gen(function* () {
				const totals = aggregate(rollup, {
					measures: [
						measure("rows", { function: "count" }),
						measure("total", { function: "sum", expr: column(rollup, "measure1") }),
					],
				});
				expect((yield* execute(totals)).items).toEqual(
					yield* expected(
						sql`select count(*)::integer as rows, sum(measure1)::float8 as total from derived_rollup
						where user_id = 'owner'`,
					),
				);

				const january = and(
					activity,
					gte(column(rollup, "day"), castDate(literal("2026-01-01T00:00:00.000Z"))),
					lt(column(rollup, "day"), castDate(literal("2026-02-01T00:00:00.000Z"))),
				);
				expect((yield* execute({ ...totals, where: january })).items).toEqual(
					yield* expected(
						sql`select count(*)::integer as rows, sum(measure1)::float8 as total from derived_rollup
						where user_id = 'owner' and plugin_id = 'keyed' and rollup = 'activity'
							and day >= '2026-01-01T00:00:00Z' and day < '2026-02-01T00:00:00Z'`,
					),
				);
				const plan = yield* (yield* ExecutedStatements).plan(
					(statement) => statement.includes('"derived_rollup"'),
					"(format text)",
				);
				expect(plan.map(String).join("\n")).toContain("derived_rollup_day_idx");
			}),
		testTimeout,
	);

	test.effect(
		"ranks groups before joining the entity a dimension names, reading only the page's entities",
		() =>
			Effect.gen(function* () {
				const pages = Effect.fn(function* (query: NamedQuery) {
					const first = yield* execute(query);
					const next = first.pageInfo?.nextCursor;
					assert(typeof next === "string");
					return [first.items, (yield* execute(query, next)).items];
				});
				const joined = yield* pages(ranking("inner"));
				const deferred = yield* pages(ranking("left"));
				expect(deferred).toEqual(joined);
				expect(deferred[0]).toEqual(
					yield* expected(sql`select r.dimension2 as "entityId", r.dimension1 as kind, e.name,
						sum(r.measure1)::float8 as total
					from derived_rollup r left join entity e on e.id = r.dimension2
					where r.user_id = 'owner' and r.plugin_id = 'keyed' and r.rollup = 'activity'
					group by 1, 2, 3 order by total desc, r.dimension2 collate "C", r.dimension1 collate "C" limit 3`),
				);
				const [plan] = yield* (yield* ExecutedStatements).plan(
					(statement) => statement.includes('"aggregateGroups"'),
					"(analyze, format json)",
				);
				assert(isUnknownArray(plan) && isObjectRecord(plan[0]));
				expect(scannedRows(plan[0]["Plan"], "entity")).toBeLessThanOrEqual(4);
			}),
		testTimeout,
	);

	test.effect(
		"pages deferred groups with null keys as the joined rows would, and keeps a join every group reads",
		() =>
			Effect.gen(function* () {
				const sparse = (where: Predicate) =>
					aggregate(rollup, {
						where,
						limit: 2,
						orderBy: [measureDescending("total"), groupAscending("entityId")],
						joins: [join("left", item, eq(column(item, "id"), column(rollup, "dimension2")))],
						measures: [measure("total", { function: "sum", expr: column(rollup, "measure1") })],
						groupBy: [
							field("entityId", column(rollup, "dimension2")),
							field("kind", column(rollup, "dimension1")),
							field("name", column(item, "name")),
						],
					});
				const rows = and(
					eq(column(rollup, "pluginId"), literal("keyed")),
					eq(column(rollup, "rollup"), literal("sparse")),
				);
				const deferred = yield* everyPage(sparse(rows));
				expect(deferred).toEqual(
					yield* everyPage(
						sparse(and(rows, or(isNull(column(item, "id")), isNotNull(column(item, "id"))))),
					),
				);
				expect(deferred).toContainEqual({ total: 3, name: null, entityId: null, kind: "kind-0" });
				expect(deferred).toHaveLength(7);

				const named = yield* execute(
					aggregate(rollup, {
						limit: 5,
						where: rows,
						orderBy: [groupAscending("name")],
						groupBy: [field("name", column(item, "name"))],
						joins: [join("left", item, eq(column(item, "id"), literal("item-0001")))],
						measures: [measure("total", { function: "sum", expr: column(rollup, "measure1") })],
					}),
				);
				expect(named.items).toEqual([{ total: 12, name: "Item 1" }]);
			}),
		testTimeout,
	);
});
