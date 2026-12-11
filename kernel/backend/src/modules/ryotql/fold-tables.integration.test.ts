import { expect } from "bun:test";

import { PgClient } from "@effect/sql-pg";
import type { NamedQuery } from "@ryot-io/contract/modules/ryotql/authored";
import {
	aggregate,
	and,
	ascending,
	column,
	count,
	descending,
	eq,
	field,
	join,
	literal,
	measure,
	neq,
	rows,
	table,
} from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { derivedFake } from "@ryot-io/testing/fakes";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { makeAppConfigLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { unavailableComputedQueriesLayer } from "./computed.test-support";
import { RyotQLService } from "./service";

const LINKS = 20000;

class ExecutedStatements extends Context.Service<
	ExecutedStatements,
	{ readonly plan: (matching: (statement: string) => boolean) => Effect.Effect<string, unknown> }
>()("@ryot-io/kernel-backend/modules/ryotql/fold-tables.integration.test/ExecutedStatements") {}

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
				plan: (matching) => {
					const executed = statements.findLast(({ statement }) => matching(statement));
					assert(executed);
					return Effect.map(
						client.unsafe<{ readonly "QUERY PLAN": string }>(
							`explain ${executed.statement}`,
							executed.params,
						),
						(planRows) => planRows.map((row) => row["QUERY PLAN"]).join("\n"),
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
		('keyed', 'inactive', 'test/keyed', 'keyed'), ('unkeyed', 'inactive', 'test/unkeyed', 'unkeyed')`);
	yield* run(sql`insert into entity (id, name, user_id, entity_schema_slug)
		select 'subject-' || lpad(g::text, 5, '0'), 'Subject ' || g, 'owner', 'item'
		from generate_series(1, ${LINKS}) g
		union all select 'list', 'List', 'owner', 'list'
		union all select 'foreign', 'Foreign', 'other', 'item'
		union all select 'foreign-list', 'Foreign list', 'other', 'list'`);
	yield* run(sql`insert into relationship
			(id, user_id, source_entity_id, target_entity_id, relationship_schema_slug, relationship_schema_plugin_id)
		select 'link-' || lpad(g::text, 5, '0'), 'owner', 'subject-' || lpad(g::text, 5, '0'), 'list', 'listed', 'keyed'
		from generate_series(1, ${LINKS}) g
		union all select 'foreign-link', 'other', 'foreign', 'foreign-list', 'listed', 'keyed'`);
	yield* run(sql`insert into derived_value
			(user_id, kind, target_id, subject_entity_id, plugin_id, plugin_revision_id, value, status)
		select 'owner', 'subject', 'subject-' || lpad(g::text, 5, '0'), 'subject-' || lpad(g::text, 5, '0'),
			'keyed', 'revision', '{}'::jsonb,
			case when g = 7 then 'failed' when g in (3, 5) then 'pending' else 'ready' end
		from generate_series(1, ${LINKS}) g
		union all select 'other', 'subject', 'foreign', 'foreign', 'keyed', 'revision', '{}'::jsonb, 'pending'`);
	yield* run(sql`insert into derived_value
			(user_id, kind, target_id, subject_entity_id, plugin_id, plugin_revision_id, value,
				target_schema_slug, filter_key, sort_at)
		select 'owner', 'relationship', 'link-' || lpad(g::text, 5, '0'), 'subject-' || lpad(g::text, 5, '0'),
			'keyed', 'revision', jsonb_build_object('rank', g), 'listed',
			(array['open', 'closed', 'paused'])[g % 3 + 1],
			case when g % 50 = 0 then null else timestamptz '2026-01-01T00:00:00Z' + make_interval(mins => g / 2) end
		from generate_series(1, ${LINKS}) g
		union all select 'other', 'relationship', 'foreign-link', 'foreign', 'keyed', 'revision', '{}'::jsonb,
			'listed', 'open', timestamptz '2027-01-01T00:00:00Z'`);
	yield* run(sql`insert into derived_rebuild (user_id, plugin_id, status) values
		('owner', 'keyed', 'pending'), ('other', 'keyed', 'failed')`);
	yield* run(sql`analyze entity, relationship, derived_value, derived_rebuild`);
});

const databaseLayer = Layer.merge(
	RyotQLService.layer.pipe(Layer.provide(unavailableComputedQueriesLayer)),
	Layer.effectDiscard(seed),
).pipe(
	Layer.provideMerge(explainingDatabaseLayer),
	Layer.provideMerge(isolatedDatabaseLayer("ryotql_fold_tables")),
);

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

const allPages = Effect.fn(function* (query: NamedQuery) {
	const service = yield* RyotQLService;
	const items: unknown[] = [];
	let after: string | undefined;
	do {
		const result = (yield* service.executeForUser(
			"owner",
			null,
			"plugin",
			{
				pages: { rows: { after } },
				source: { kind: "inline", document: { queries: { rows: query } } },
			},
			"internal",
		)).data["rows"];
		assert(result?.type === "rows");
		items.push(...result.items);
		after = result.pageInfo.nextCursor ?? undefined;
	} while (after !== undefined);
	return items;
});

const projection = table("relationshipProjection", "projection");
const link = table("relationship", "link");
const subject = table("entity", "subject");
const backlog = table("foldBacklog", "backlog");

const openPage = rows(projection, {
	limit: 3,
	orderBy: [
		descending(column(projection, "sortKey")),
		descending(column(projection, "subjectEntityId")),
	],
	joins: [
		join("inner", link, eq(column(link, "id"), column(projection, "relationshipId"))),
		join("inner", subject, eq(column(subject, "id"), column(projection, "subjectEntityId"))),
	],
	fields: [
		field("name", column(subject, "name")),
		field("sortKey", column(projection, "sortKey")),
		field("filterKey", column(projection, "filterKey")),
		field("value", column(projection, "value")),
	],
	where: and(
		eq(column(projection, "relationshipSchemaPluginId"), literal("keyed")),
		eq(column(projection, "relationshipSchemaSlug"), literal("listed")),
		eq(column(projection, "filterKey"), literal("open")),
	),
});

const plainSort = /(^|->\s+)Sort\s+\(/m;

layer(databaseLayer.pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect(
		"pages a filtered relationship projection list by its key index with at most an incremental sort",
		() =>
			Effect.gen(function* () {
				expect(yield* execute(openPage)).toEqual([
					{
						filterKey: "open",
						name: "Subject 19998",
						value: { rank: 19998 },
						sortKey: "2026-01-07T22:39:00.000Z",
					},
					{
						filterKey: "open",
						name: "Subject 19995",
						value: { rank: 19995 },
						sortKey: "2026-01-07T22:37:00.000Z",
					},
					{
						filterKey: "open",
						name: "Subject 19992",
						value: { rank: 19992 },
						sortKey: "2026-01-07T22:36:00.000Z",
					},
				]);
				const plan = yield* (yield* ExecutedStatements).plan((statement) =>
					statement.includes('"derived_value"'),
				);
				expect(plan).toContain("derived_value_key_idx");
				expect(plan).not.toMatch(plainSort);
			}),
		testTimeout,
	);

	test.effect(
		"reads only the caller's unsettled subjects and recorded rebuilds as the fold backlog",
		() =>
			Effect.gen(function* () {
				expect(
					yield* allPages(
						rows(backlog, {
							limit: 1,
							orderBy: [
								ascending(column(backlog, "pluginId")),
								descending(column(backlog, "entityId")),
							],
							fields: [
								field("pluginId", column(backlog, "pluginId")),
								field("entityId", column(backlog, "entityId")),
								field("status", column(backlog, "status")),
							],
						}),
					),
				).toEqual([
					{ status: "failed", pluginId: "keyed", entityId: "subject-00007" },
					{ pluginId: "keyed", status: "pending", entityId: "subject-00005" },
					{ pluginId: "keyed", status: "pending", entityId: "subject-00003" },
					{ entityId: null, status: "pending", pluginId: "keyed" },
				]);
				const counted = table("entity", "counted");
				expect(
					yield* allPages(
						rows(backlog, {
							limit: 2,
							orderBy: [
								ascending(column(backlog, "pluginId")),
								descending(column(backlog, "entityId")),
							],
							fields: [
								field("entityId", column(backlog, "entityId")),
								field(
									"entities",
									count(counted, { where: eq(column(counted, "id"), column(backlog, "entityId")) }),
								),
							],
						}),
					),
				).toEqual([
					{ entities: 1, entityId: "subject-00007" },
					{ entities: 1, entityId: "subject-00005" },
					{ entities: 1, entityId: "subject-00003" },
					{ entities: 0, entityId: null },
				]);
				yield* (yield* ExecutedStatements).plan((statement) => statement.includes('"ryotqlPage"'));
				expect(
					yield* execute(
						aggregate(backlog, {
							measures: [measure("count", { function: "count" })],
							where: eq(column(backlog, "pluginId"), literal("keyed")),
						}),
					),
				).toEqual([{ count: 4 }]);
				const plan = yield* (yield* ExecutedStatements).plan((statement) =>
					statement.includes("derived_rebuild"),
				);
				expect(plan).toContain("derived_value_unsettled_idx");
			}),
		testTimeout,
	);
	test.effect(
		"compiles ownership filters to owner column conditions instead of the computed value",
		() =>
			Effect.gen(function* () {
				const service = yield* RyotQLService;
				const statements = yield* ExecutedStatements;
				for (const [compare, condition, matches] of [
					[eq, "user_id IS NULL", 0],
					[neq, "user_id IS NOT NULL", 1],
				] as const) {
					const response = yield* service.executeForAdmin({
						source: {
							kind: "inline",
							document: {
								queries: {
									query: rows(link, {
										limit: 1,
										fields: [field("id", column(link, "id"))],
										where: compare(column(link, "ownership"), literal("global")),
									}),
								},
							},
						},
					});
					expect(response.data["query"]?.items).toHaveLength(matches);
					const plan = yield* statements.plan((statement) => statement.includes(condition));
					expect(plan).toContain(condition);
					expect(plan).not.toContain("CASE");
				}
			}),
		testTimeout,
	);
});
