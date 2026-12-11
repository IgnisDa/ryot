import { expect } from "bun:test";

import type { NamedQuery } from "@ryot-io/contract/modules/ryotql/authored";
import {
	aggregate,
	ascending,
	column,
	count,
	dateBucket,
	descending,
	eq,
	exists,
	field,
	groupAscending,
	join,
	literal,
	measure,
	measureDescending,
	rows,
	table,
} from "@ryot-io/ryotql";
import { MAX_PAGE_ROWS } from "@ryot-io/ryotql/paging";
import { assert } from "@ryot-io/testing/assert";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { unavailableComputedQueriesLayer } from "./computed.test-support";
import { RyotQLService } from "./service";

const subject = table("entity", "subject");
const source = table("event", "source");
const linked = table("event", "linked");
const ofSubject = { where: eq(column(source, "entityId"), column(subject, "id")) };
const eventCounts: Readonly<Record<string, number>> = { a: 3, b: 1, c: 0, d: 2, e: 1 };

const seed = Effect.gen(function* () {
	const session = yield* DatabaseSession;
	yield* session.run((db) =>
		Effect.gen(function* () {
			yield* db
				.insert(tables.user)
				.values([{ id: "owner", name: "Owner", email: "owner@example.test" }]);
			yield* db
				.insert(tables.entity)
				.values(
					Object.keys(eventCounts).map((id) => ({
						id,
						name: id,
						userId: "owner",
						entitySchemaSlug: "root",
					})),
				);
			yield* db
				.insert(tables.event)
				.values(
					Object.entries(eventCounts).flatMap(([entityId, total], entityIndex) =>
						Array.from({ length: total }, (_, index) => ({
							entityId,
							userId: "owner",
							sessionEntityId: "a",
							id: `${entityId}-${index}`,
							eventSchemaSlug: "occurrence",
							occurredAt: new Date(Date.UTC(2026, 0, 15 + index, entityIndex)),
						})),
					),
				);
		}),
	);
});

const databaseLayer = Layer.merge(
	RyotQLService.layer.pipe(Layer.provide(unavailableComputedQueriesLayer)),
	Layer.effectDiscard(seed),
).pipe(Layer.provideMerge(isolatedDatabaseLayer("ryotql_rows_page")));

const allPages = Effect.fn(function* (query: () => NamedQuery) {
	const service = yield* RyotQLService;
	const pages: unknown[][] = [];
	let after: string | undefined;
	do {
		const result = (yield* service.executeForUser(
			"owner",
			null,
			"plugin",
			{
				pages: { page: { after } },
				source: { kind: "inline", document: { queries: { page: query() } } },
			},
			"internal",
		)).data["page"];
		assert(result?.pageInfo !== undefined);
		pages.push([...result.items]);
		after = result.pageInfo.nextCursor ?? undefined;
	} while (after !== undefined);
	return pages;
});

const subjectFields = [
	field("id", column(subject, "id")),
	field("events", count(source, ofSubject)),
];

layer(databaseLayer.pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect("pages rows whose aggregates only their fields read", () =>
		Effect.gen(function* () {
			const pages = yield* allPages(() =>
				rows(subject, {
					limit: 2,
					fields: subjectFields,
					orderBy: [ascending(column(subject, "name"))],
				}),
			);
			expect(pages).toEqual([
				[
					{ id: "a", events: 3 },
					{ id: "b", events: 1 },
				],
				[
					{ id: "c", events: 0 },
					{ id: "d", events: 2 },
				],
				[{ id: "e", events: 1 }],
			]);
		}),
	);

	test.effect("pages constant-null sort branches with stable ties in both directions", () =>
		Effect.gen(function* () {
			for (const order of [ascending, descending]) {
				const pages = yield* allPages(() =>
					rows(subject, { limit: 2, fields: subjectFields, orderBy: [order(literal(null))] }),
				);
				expect(pages).toEqual([
					[
						{ id: "a", events: 3 },
						{ id: "b", events: 1 },
					],
					[
						{ id: "c", events: 0 },
						{ id: "d", events: 2 },
					],
					[{ id: "e", events: 1 }],
				]);
			}
		}),
	);

	test.effect("applies the filter before choosing the page", () =>
		Effect.gen(function* () {
			const pages = yield* allPages(() =>
				rows(subject, {
					limit: 2,
					fields: subjectFields,
					where: exists(source, ofSubject),
					orderBy: [ascending(column(subject, "name"))],
				}),
			);
			expect(pages.flat()).toEqual([
				{ id: "a", events: 3 },
				{ id: "b", events: 1 },
				{ id: "d", events: 2 },
				{ id: "e", events: 1 },
			]);
		}),
	);

	test.effect("keeps every joined row when a page splits one root row", () =>
		Effect.gen(function* () {
			const pages = yield* allPages(() =>
				rows(subject, {
					limit: 2,
					orderBy: [ascending(column(subject, "name"))],
					fields: [...subjectFields, field("linked", column(linked, "id"))],
					joins: [join("inner", linked, eq(column(linked, "entityId"), column(subject, "id")))],
				}),
			);
			expect(pages).toEqual([
				[
					{ id: "a", events: 3, linked: "a-0" },
					{ id: "a", events: 3, linked: "a-1" },
				],
				[
					{ id: "a", events: 3, linked: "a-2" },
					{ id: "b", events: 1, linked: "b-0" },
				],
				[
					{ id: "d", events: 2, linked: "d-0" },
					{ id: "d", events: 2, linked: "d-1" },
				],
				[{ id: "e", events: 1, linked: "e-0" }],
			]);
		}),
	);

	test.effect("runs a filter and order that read the aggregate over every row", () =>
		Effect.gen(function* () {
			const events = count(source, ofSubject);
			const pages = yield* allPages(() =>
				rows(subject, {
					limit: 2,
					fields: subjectFields,
					orderBy: [ascending(events)],
					where: eq(events, literal(1)),
				}),
			);
			expect(pages.flat()).toEqual([
				{ id: "b", events: 1 },
				{ id: "e", events: 1 },
			]);
		}),
	);

	test.effect("pages an aggregate grouped by a date bucket", () =>
		Effect.gen(function* () {
			const pages = yield* allPages(() =>
				aggregate(source, {
					limit: 2,
					orderBy: [groupAscending("day")],
					measures: [measure("events", { function: "count" })],
					groupBy: [
						field(
							"day",
							dateBucket(column(source, "occurredAt"), { bucket: "day", timeZone: "UTC" }),
						),
					],
				}),
			);
			expect(pages).toEqual([
				[
					{ events: 4, day: "2026-01-15T00:00:00.000Z" },
					{ events: 2, day: "2026-01-16T00:00:00.000Z" },
				],
				[{ events: 1, day: "2026-01-17T00:00:00.000Z" }],
			]);
		}),
	);

	test.effect("pages an aggregate ordered by its latest date", () =>
		Effect.gen(function* () {
			const pages = yield* allPages(() =>
				aggregate(source, {
					limit: 2,
					orderBy: [measureDescending("latest")],
					groupBy: [field("entity", column(source, "entityId"))],
					measures: [
						measure("latest", { function: "maximum", expr: column(source, "occurredAt") }),
					],
				}),
			);
			expect(pages).toEqual([
				[
					{ entity: "a", latest: "2026-01-17T00:00:00.000Z" },
					{ entity: "d", latest: "2026-01-16T03:00:00.000Z" },
				],
				[
					{ entity: "e", latest: "2026-01-15T04:00:00.000Z" },
					{ entity: "b", latest: "2026-01-15T01:00:00.000Z" },
				],
			]);
		}),
	);

	test.effect("reads every group of a grouped aggregate that cannot resume in one page", () =>
		Effect.gen(function* () {
			const service = yield* RyotQLService;
			const groups = aggregate(subject, {
				orderBy: [groupAscending("name")],
				measures: [measure("count", { function: "count" })],
				groupBy: [
					field("name", column(subject, "name")),
					field("properties", column(subject, "properties")),
				],
			});
			const execute = (pages?: { readonly groups: { readonly after?: string } }) =>
				service.executeForUser(
					"owner",
					null,
					"plugin",
					{ pages, source: { kind: "inline", document: { queries: { groups } } } },
					"screen",
				);
			const result = (yield* execute()).data["groups"];
			expect(result?.items.map((item) => item["name"])).toEqual(Object.keys(eventCounts));
			expect(result?.pageInfo).toEqual({ hasMore: false, nextCursor: null, limit: MAX_PAGE_ROWS });
			expect(yield* Effect.flip(execute({ groups: {} }))).toMatchObject({
				reason: { code: "invalid-query" },
			});
		}),
	);
});
