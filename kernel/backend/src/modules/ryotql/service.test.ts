import { expect } from "bun:test";

import { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import { DbError } from "@ryot-io/contract/errors";
import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import {
	PluginId,
	PluginPackageId,
	PluginRevisionId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import {
	aggregate,
	and,
	ascending,
	castDate,
	castNumber,
	castText,
	coalesce,
	column,
	concat,
	conditional,
	contains,
	count,
	countDistinct,
	currentDate,
	dateBucket,
	descending,
	divide,
	eq,
	exists,
	field,
	first,
	floor,
	groupDescending,
	gt,
	gte,
	inArray,
	include,
	integer,
	isNotNull,
	isNull,
	join,
	jsonArrayCount,
	jsonArrayExists,
	jsonArrayFirst,
	jsonElement,
	jsonElementsJoin,
	jsonPath,
	kebabCase,
	literal,
	localDate,
	localHour,
	lt,
	lte,
	maximum,
	measure,
	measureDescending,
	not,
	or,
	round,
	rows,
	star,
	sum,
	table,
	titleCase,
} from "@ryot-io/ryotql";
import { allCollectionsRecipe } from "@ryot-io/ryotql-recipes/collections";
import { navigationRecipe } from "@ryot-io/ryotql-recipes/navigation";
import { pluginClientCatalogRecipe } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { parameters } from "@ryot-io/ryotql/authoring";
import { queryPaging } from "@ryot-io/ryotql/paging";
import { assert } from "@ryot-io/testing/assert";
import { anyOf } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { PgDialect } from "drizzle-orm/pg-core";
import { Context, Effect, Layer, Ref, Result, Schema } from "effect";

import { DefinitionCatalog, type UserCatalog } from "#modules/definitions/catalog";
import { mapDatabaseErrors } from "#platform/db/errors";
import { dieOnSessionState } from "#platform/db/session";
import { entitlementsLayer } from "#platform/entitlements.test-support";
import { HmacSigner } from "#platform/storage/hmac-signer";
import { fakeDatabaseSession, makeAppConfigLayer } from "#testing/effect";

import { unavailableComputedQueriesLayer } from "./computed.test-support";
import { RyotQLEngine } from "./engine";
import { RyotQLService } from "./service";
import { RyotQLSources } from "./sources";

const getCollectionsQuery = () => {
	const query = allCollectionsRecipe.document.queries["collections"];
	assert(query);
	return query;
};
const encodeCursor = (value: unknown) =>
	Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(value).pipe(
		Effect.orDie,
		Effect.map((text) => Buffer.from(text).toString("base64url")),
	);

class RecordedStatements extends Context.Service<
	RecordedStatements,
	{ readonly statements: Effect.Effect<ReadonlyArray<string>> }
>()("@ryot-io/kernel-backend/modules/ryotql/service.test/RecordedStatements") {}

const emptyCatalog = (userId: string): UserCatalog => ({
	userId,
	folds: [],
	plugins: [],
	savedViews: [],
	eventSchemas: [],
	entitySchemas: [],
	signalSchemas: [],
	calendarSources: [],
	relationshipSchemas: [],
});

const makeServiceLayer = (
	queryResult: Effect.Effect<readonly Record<string, unknown>[], DbError> = Effect.succeed([]),
) =>
	Layer.effect(RyotQLService, RyotQLService.make).pipe(
		Layer.provideMerge(Layer.effect(RyotQLEngine, RyotQLEngine.make)),
		Layer.provide(unavailableComputedQueriesLayer),
		Layer.provide(entitlementsLayer([])),
		Layer.provide(HmacSigner.layer.pipe(Layer.provide(makeAppConfigLayer()))),
		Layer.provide(
			Layer.mock(RyotQLSources)({
				membershipSources: () => Effect.succeed([]),
				resolve: (_scope, source) =>
					source.kind === "inline"
						? Effect.succeed({
								values: {},
								kind: "document",
								document: source.document,
								selectedQuery: source.query,
								identity: JSON.stringify(source),
							})
						: Effect.die("Unexpected source"),
			}),
		),
		Layer.provide(
			Layer.mock(DefinitionCatalog)({
				userPlugins: () => Effect.succeed([]),
				forUser: (userId) => Effect.succeed(emptyCatalog(userId)),
				revision: () =>
					Effect.succeed({
						...emptyCatalog(""),
						sections: {
							hooks: [],
							folds: [],
							scripts: [],
							workflows: [],
							signalSchemas: [],
							client: undefined,
							queries: undefined,
							agentInstructions: null,
							oauthProviders: undefined,
							startingPoints: undefined,
							configSchema: { fields: {} },
							userSettingsSchema: undefined,
						},
					}),
			}),
		),
		Layer.provideMerge(
			Layer.unwrap(
				Effect.gen(function* () {
					const recorded = yield* Ref.make<ReadonlyArray<string>>([]);
					const dialect = new PgDialect();
					const emptySelection = Object.assign(Effect.succeed([]), {
						limit: () => Effect.succeed([]),
					});
					const db = {
						select: () => ({ from: () => ({ where: () => emptySelection }) }),
						execute: (query: Parameters<typeof dialect.sqlToQuery>[0]) => {
							const statement = dialect.sqlToQuery(query).sql;
							return Ref.update(recorded, (all) => [...all, statement]).pipe(
								Effect.andThen(
									statement.startsWith("SET ") || statement.includes("set_config(")
										? Effect.succeed([])
										: queryResult,
								),
							);
						},
					};
					return Layer.merge(
						fakeDatabaseSession(db, {
							transaction: (work) => mapDatabaseErrors(dieOnSessionState(work)),
						}),
						Layer.succeed(RecordedStatements, { statements: Ref.get(recorded) }),
					);
				}),
			),
		),
	);

layer(makeServiceLayer())((test) => {
	test.effect(
		"joins fold output per read event and shares correlated ranking work",
		() =>
			Effect.gen(function* () {
				const service = yield* RyotQLService;
				const subject = table("entity", "subject");
				const source = table("event", "source");
				const sourceScope = {
					where: and(
						eq(column(source, "entityId"), column(subject, "id")),
						eq(column(source, "projectionStatus"), literal("ready")),
					),
				};
				const total = sum(
					source,
					castNumber(jsonPath(column(source, "projection"), "score")),
					sourceScope,
				);
				yield* service.executeForUser(
					"user-1",
					null,
					"plugin",
					{
						source: {
							kind: "inline",
							document: {
								queries: {
									ranking: rows(subject, {
										orderBy: [descending(total)],
										fields: [
											field("total", total),
											field("sameTotal", total),
											field("count", count(source, sourceScope)),
											field("events", countDistinct(source, column(source, "id"), sourceScope)),
											field(
												"entities",
												countDistinct(source, column(source, "entityId"), sourceScope),
											),
											field(
												"sessions",
												countDistinct(source, column(source, "sessionEntityId"), sourceScope),
											),
										],
									}),
								},
							},
						},
					},
					"internal",
				);
				const statements = yield* (yield* RecordedStatements).statements;
				const statement = statements.find((value) =>
					value.includes("left join derived_value p on p.user_id = e.user_id"),
				);
				assert(statement);
				expect(statement.match(/left join derived_value p on/g)).toHaveLength(1);
				expect(statement.match(/SUM\(/g)).toHaveLength(1);
				expect(statement.match(/COUNT\(/g)).toHaveLength(4);
				expect(statement.match(/SELECT \* FROM "event"/g)).toHaveLength(1);
				expect(statement.match(/CROSS JOIN LATERAL/g)).toHaveLength(1);
				expect(statement).toMatch(/("aggregate\d+_0"\."v0") AS "f0v", \1 AS "f1v"/);
				expect(statement).toMatch(/"aggregate\d+_0"\."v0" AS "o0"/);
				expect(statement).not.toContain('"ryotqlPage"');
			}),
		testTimeout,
	);

	test.effect(
		"picks the page before running aggregates only its fields read",
		() =>
			Effect.gen(function* () {
				const service = yield* RyotQLService;
				const subject = table("entity", "subject");
				const source = table("event", "source");
				const sourceScope = { where: eq(column(source, "entityId"), column(subject, "id")) };
				yield* service.executeForUser(
					"user-1",
					null,
					"plugin",
					{
						source: {
							kind: "inline",
							document: {
								queries: {
									ranking: rows(subject, {
										orderBy: [ascending(column(subject, "name"))],
										fields: [field("events", count(source, sourceScope))],
									}),
								},
							},
						},
					},
					"internal",
				);
				const statements = yield* (yield* RecordedStatements).statements;
				const statement = statements.find((value) => value.includes('"ryotqlPage"'));
				assert(statement);
				const [page, outer] = statement.split('FROM "ryotqlPage"');
				assert(page && outer);
				expect(page).not.toContain("CROSS JOIN LATERAL");
				expect(outer).toContain("CROSS JOIN LATERAL");
			}),
		testTimeout,
	);

	test.effect(
		"reads the values of one correlated first through one lateral, after picking the page",
		() =>
			Effect.gen(function* () {
				const service = yield* RyotQLService;
				const subject = table("entity", "subject");
				const source = table("event", "source");
				const latest = (select: Parameters<typeof first>[1]["select"]) =>
					first(source, {
						select,
						orderBy: [descending(column(source, "occurredAt"))],
						where: eq(column(source, "entityId"), column(subject, "id")),
					});
				yield* service.executeForUser(
					"user-1",
					null,
					"plugin",
					{
						source: {
							kind: "inline",
							document: {
								queries: {
									latest: rows(subject, {
										orderBy: [ascending(column(subject, "name"))],
										fields: [
											field("slug", latest(column(source, "eventSchemaSlug"))),
											field("session", latest(column(source, "sessionEntityId"))),
											field("sameSession", latest(column(source, "sessionEntityId"))),
										],
									}),
								},
							},
						},
					},
					"internal",
				);
				const statements = yield* (yield* RecordedStatements).statements;
				const statement = statements.findLast((value) => value.includes('"ryotqlPage"'));
				assert(statement);
				const [page, outer] = statement.split('FROM "ryotqlPage"');
				assert(page && outer);
				expect(page).not.toContain("LEFT JOIN LATERAL");
				expect(outer.match(/LEFT JOIN LATERAL/g)).toHaveLength(1);
				expect(statement.match(/LIMIT 1\)/g)).toHaveLength(1);
				expect(statement).toMatch(/("first\d+_0"\."v1") AS "f1v", \1 AS "f2v"/);
			}),
		testTimeout,
	);

	test.effect(
		"guards laterals read only in a conditional's branch by its condition and renders each read once",
		() =>
			Effect.gen(function* () {
				const service = yield* RyotQLService;
				const subject = table("entity", "subject");
				const source = table("event", "source");
				const scope = { where: eq(column(source, "entityId"), column(subject, "id")) };
				const latest = (select: Parameters<typeof first>[1]["select"]) =>
					first(source, {
						select,
						where: scope.where,
						orderBy: [descending(column(source, "occurredAt"))],
					});
				const named = isNull(column(subject, "name"));
				const slug = conditional(named, latest(column(source, "eventSchemaSlug")), literal(""));
				const events = conditional(named, count(source, scope), literal(0));
				const execute = (
					query: Omit<Parameters<typeof rows>[1], "orderBy"> & {
						readonly orderBy?: Parameters<typeof rows>[1]["orderBy"];
					},
				) =>
					Effect.gen(function* () {
						yield* service.executeForUser(
							"user-1",
							null,
							"plugin",
							{
								source: {
									kind: "inline",
									document: {
										queries: {
											branches: rows(subject, {
												orderBy: [ascending(column(subject, "id"))],
												...query,
											}),
										},
									},
								},
							},
							"internal",
						);
						const statement = (yield* (yield* RecordedStatements).statements).findLast((value) =>
							value.includes("CASE"),
						);
						assert(statement);
						return statement;
					});

				const branched = yield* execute({
					where: eq(slug, literal("logged")),
					orderBy: [ascending(slug), descending(events)],
					fields: [
						field("slug", slug),
						field("events", events),
						field(
							"session",
							conditional(named, latest(column(source, "sessionEntityId")), literal("")),
						),
						field("unnamed", conditional(named, literal(0), count(source, scope))),
					],
				});
				expect(branched.match(/LIMIT 1\)/g)).toHaveLength(1);
				expect(branched.match(/COUNT\(/g)).toHaveLength(1);
				expect(branched).toMatch(
					/LEFT JOIN LATERAL \(SELECT [^]* AND \(t0\.name IS NULL\)\s+ORDER BY [^]* LIMIT 1\) "first\d+_0"/,
				);
				expect(branched).toMatch(
					/CROSS JOIN LATERAL \(SELECT COUNT\(\*\)[^]* AND \(\(t0\.name IS NULL\) OR \(NOT \(t0\.name IS NULL\)\)\)\s*\) "aggregate\d+_0"/,
				);

				const lone = yield* execute({ fields: [field("events", events), field("slug", slug)] });
				expect(lone).not.toContain("JOIN LATERAL");

				const fused = yield* execute({
					fields: [
						field("slug", slug),
						field("events", events),
						field("total", count(source, scope)),
						field("again", latest(column(source, "createdAt"))),
					],
				});
				expect(fused.match(/CROSS JOIN LATERAL/g)).toHaveLength(1);
				expect(fused.match(/LEFT JOIN LATERAL/g)).toHaveLength(1);
				expect(fused).not.toMatch(/IS NULL\)\s+ORDER BY/);
				expect(fused).toMatch(/THEN "aggregate\d+_0"\."v0"/);
			}),
		testTimeout,
	);

	test.effect(
		"starts from the date only when a query closes an occursAt range",
		() =>
			Effect.gen(function* () {
				const entity = table("entity", "entity");
				const occursAt = column(entity, "occursAt");
				const from = castDate(literal("2026-09-01"));
				const until = castDate(literal("2026-09-08"));
				const service = yield* RyotQLService;
				const orderBy = [ascending(occursAt)];
				yield* service.executeForUser(
					"user-1",
					null,
					"plugin",
					{
						source: {
							kind: "inline",
							document: {
								queries: {
									open: rows(entity, {
										orderBy,
										where: gte(occursAt, from),
										fields: [field("id", column(entity, "id"))],
									}),
								},
							},
						},
					},
					"internal",
				);
				const recorded = yield* RecordedStatements;
				expect((yield* recorded.statements).join()).not.toContain("join_collapse_limit");

				yield* service.executeForUser(
					"user-1",
					null,
					"plugin",
					{
						source: {
							kind: "inline",
							document: {
								queries: {
									closed: rows(entity, {
										orderBy,
										fields: [field("id", column(entity, "id"))],
										where: and(gte(occursAt, from), lte(occursAt, until)),
									}),
								},
							},
						},
					},
					"internal",
				);
				const statements = yield* recorded.statements;
				const forced = statements.findIndex((value) => value.includes("join_collapse_limit = 1"));
				const reset = statements.findIndex((value) =>
					value.includes("join_collapse_limit TO DEFAULT"),
				);
				const query = statements.findLastIndex((value) => value.includes("occurs_at"));
				expect(forced).toBeGreaterThanOrEqual(0);
				expect(forced).toBeLessThan(query);
				expect(reset).toBeGreaterThan(query);
			}),
		testTimeout,
	);

	test.effect(
		"casts canonical date literals directly and checks any other text",
		() =>
			Effect.gen(function* () {
				const entity = table("entity", "entity");
				const occursAt = column(entity, "occursAt");
				const service = yield* RyotQLService;
				yield* service.executeForUser(
					"user-1",
					null,
					"plugin",
					{
						source: {
							kind: "inline",
							document: {
								queries: {
									entities: rows(entity, {
										fields: [field("id", column(entity, "id"))],
										where: and(
											gte(occursAt, castDate(literal("2026-09-01"))),
											lt(occursAt, castDate(literal("2026-09-08T00:00:00.000Z"))),
											lt(occursAt, castDate(literal("2026-02-30"))),
										),
									}),
								},
							},
						},
					},
					"internal",
				);
				const statement = (yield* (yield* RecordedStatements).statements).findLast((value) =>
					value.includes("occurs_at"),
				);
				assert(statement);
				expect(statement.match(/occurs_at" >= \$\d+::timestamp with time zone/g)).toHaveLength(1);
				expect(statement.match(/occurs_at" < \$\d+::timestamp with time zone/g)).toHaveLength(1);
				expect(statement.match(/pg_input_is_valid/g)).toHaveLength(1);
			}),
		testTimeout,
	);

	test.effect(
		"joins a relationship's projection once after it, and its own join condition looks it up",
		() =>
			Effect.gen(function* () {
				const entity = table("entity", "entity");
				const link = table("relationship", "link");
				const state = (alias: typeof link) =>
					castText(jsonPath(column(alias, "projection"), "state"));
				const service = yield* RyotQLService;
				yield* service.executeForUser(
					"user-1",
					null,
					"plugin",
					{
						source: {
							kind: "inline",
							document: {
								queries: {
									entities: rows(entity, {
										where: eq(state(link), literal("ready")),
										fields: [field("id", column(entity, "id")), field("state", state(link))],
										joins: [
											join(
												"inner",
												link,
												and(
													eq(column(link, "sourceEntityId"), column(entity, "id")),
													isNotNull(state(link)),
												),
											),
										],
									}),
								},
							},
						},
					},
					"internal",
				);
				const statement = (yield* (yield* RecordedStatements).statements).findLast((value) =>
					value.includes('"relationship"'),
				);
				assert(statement);
				expect(statement.match(/left join derived_value t1_joined on/g)).toHaveLength(1);
				expect(statement).toContain(
					`t1."source_entity_id" = t0."id" AND ((jsonb_path_query_first((select p.value from derived_value p where p.user_id = t1.user_id`,
				);
				expect(statement.match(/\(select p\.value from derived_value p/g)).toHaveLength(1);
				expect(statement.match(/t1_joined\."value"/g)).toHaveLength(2);
			}),
		testTimeout,
	);

	test.effect(
		"computes a local date that reads no row once per statement and a row's inline",
		() =>
			Effect.gen(function* () {
				const entity = table("entity", "entity");
				const occursAt = column(entity, "occursAt");
				const timeZone = "Asia/Kolkata";
				const service = yield* RyotQLService;
				yield* service.executeForUser(
					"user-1",
					null,
					"plugin",
					{
						source: {
							kind: "inline",
							document: {
								queries: {
									entities: rows(entity, {
										fields: [field("id", column(entity, "id"))],
										where: or(
											isNull(occursAt),
											gte(occursAt, castDate(localDate(currentDate(), { timeZone }))),
											lt(castDate(localDate(occursAt, { timeZone })), occursAt),
										),
									}),
								},
							},
						},
					},
					"internal",
				);
				const statement = (yield* (yield* RecordedStatements).statements).findLast((value) =>
					value.includes("occurs_at"),
				);
				assert(statement);
				expect(statement).toContain(`"occurs_at" >= (SELECT (to_char(`);
				expect(statement).toMatch(
					/OR \(to_char\(t0\."occurs_at" AT TIME ZONE \$\d+, 'YYYY-MM-DD'\)\)::timestamp with time zone < /,
				);
				expect(statement).not.toContain("cast_operand");
			}),
		testTimeout,
	);

	test.effect(
		"compiles timezone-aware hour and year groups in SQL",
		() =>
			Effect.gen(function* () {
				const entity = table("entity", "entity");
				const service = yield* RyotQLService;
				yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{
						source: {
							kind: "inline",
							document: {
								queries: {
									hours: aggregate(entity, {
										limit: 24,
										orderBy: [groupDescending("hour")],
										measures: [measure("count", { function: "count" })],
										groupBy: [
											field(
												"hour",
												localHour(column(entity, "createdAt"), { timeZone: "America/New_York" }),
											),
										],
									}),
									years: aggregate(entity, {
										limit: 100,
										orderBy: [groupDescending("year")],
										measures: [measure("count", { function: "count" })],
										groupBy: [
											field(
												"year",
												dateBucket(column(entity, "createdAt"), {
													bucket: "year",
													timeZone: "Pacific/Auckland",
												}),
											),
										],
									}),
								},
							},
						},
					},
					"internal",
				);
				const statements = yield* (yield* RecordedStatements).statements;
				expect(
					statements.some((statement) =>
						statement.includes('extract(hour from (t0."created_at" AT TIME ZONE'),
					),
				).toBe(true);
				expect(
					statements.some((statement) => statement.includes('date_trunc($1, t0."created_at", $2)')),
				).toBe(true);
			}),
		testTimeout,
	);

	test.effect(
		"shares one narrow bounded source without lifting outer join predicates",
		() =>
			Effect.gen(function* () {
				const service = yield* RyotQLService;
				const subject = table("entity", "subject");
				const source = table("event", "source");
				const window = table("entity", "window");
				const at = castDate(jsonPath(column(window, "properties"), "at"));
				const query = {
					joins: [
						join(
							"inner",
							window,
							and(
								eq(column(source, "sessionEntityId"), column(window, "id")),
								eq(column(window, "entitySchemaSlug"), literal("batch")),
							),
						),
					],
					where: and(
						gte(at, castDate(literal("2026-01-01"))),
						lt(at, castDate(literal("2026-02-01"))),
						eq(column(source, "entityId"), column(subject, "id")),
						or(eq(column(subject, "id"), literal("a")), eq(column(window, "id"), literal("b"))),
					),
				};
				yield* service.executeForUser(
					"user-1",
					null,
					"plugin",
					{
						source: {
							kind: "inline",
							document: {
								queries: {
									rows: rows(subject, {
										fields: [
											field("count", count(source, query)),
											field(
												"sum",
												sum(
													source,
													castNumber(jsonPath(column(source, "properties"), "score")),
													query,
												),
											),
										],
									}),
								},
							},
						},
					},
					"internal",
				);
				const statements = yield* (yield* RecordedStatements).statements;
				const statement = statements.at(-1);
				assert(statement);
				expect(statement.match(/"hoisted\d+_1" AS MATERIALIZED/g)).toHaveLength(1);
				expect(statement).toMatch(/INNER JOIN "hoisted\d+_1" s\d+_t1 ON/);
				const lateral = statement.slice(statement.indexOf("CROSS JOIN LATERAL"));
				expect(lateral.match(/CROSS JOIN LATERAL/g)).toHaveLength(1);
				expect(lateral).toMatch(/s\d+_t0\."entity_id" = t0\."id"/);
				expect(lateral).toMatch(/s\d+_t0\."session_entity_id" = s\d+_t1\."id"/);
				expect(lateral).toContain('t0."id" =');
				expect(lateral).not.toMatch(/s\d+_t1\.properties/);
				expect(lateral).not.toMatch(/s\d+_t1\."entity_schema_slug"/);
			}),
		testTimeout,
	);

	test.effect(
		"keeps unbounded, nullable, conditional and subquery ranges on the existing path",
		() =>
			Effect.gen(function* () {
				const service = yield* RyotQLService;
				const before = yield* (yield* RecordedStatements).statements;
				const subject = table("entity", "subject");
				const source = table("event", "source");
				const window = table("entity", "window");
				const at = column(source, "occurredAt");
				const lower = gte(at, castDate(literal("2026-01-01")));
				const upper = lt(at, castDate(literal("2026-02-01")));
				const correlated = eq(column(source, "entityId"), column(subject, "id"));
				const conditionalAt = conditional(isNotNull(column(subject, "id")), at, literal(null));
				const nestedAt = first(window, {
					select: column(window, "createdAt"),
					orderBy: [ascending(column(window, "id"))],
				});
				for (const query of [
					{ where: and(lower, correlated) },
					{ where: and(upper, correlated) },
					{ where: and(or(lower), upper, correlated) },
					{
						where: and(
							lower,
							lt(column(subject, "createdAt"), castDate(literal("2026-02-01"))),
							correlated,
						),
					},
					{
						where: and(
							gte(conditionalAt, castDate(literal("2026-01-01"))),
							lt(conditionalAt, castDate(literal("2026-02-01"))),
							correlated,
						),
					},
					{ where: and(lower, lt(at, nestedAt), correlated) },
					{
						where: and(lower, upper, correlated),
						joins: [
							join("left", window, eq(column(source, "sessionEntityId"), column(window, "id"))),
						],
					},
					{
						where: and(lower, upper, correlated),
						joins: [jsonElementsJoin("inner", "entry", column(source, "properties"))],
					},
				]) {
					yield* service.executeForUser(
						"user-1",
						null,
						"plugin",
						{
							source: {
								kind: "inline",
								document: {
									queries: {
										rows: rows(subject, { fields: [field("count", count(source, query))] }),
									},
								},
							},
						},
						"internal",
					);
				}
				const statements = yield* (yield* RecordedStatements).statements;
				expect(
					statements.slice(before.length).every((statement) => !statement.includes('"hoisted')),
				).toBe(true);
			}),
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"executes named queries sequentially in one configured transaction",
		() => {
			const collectionQuery = getCollectionsQuery();
			const doc = { queries: { first: collectionQuery, second: collectionQuery } };

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const response = yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { document: doc, kind: "inline" } },
					"internal",
				);

				expect(Object.keys(response.data)).toEqual(["first", "second"]);
				const statements = yield* (yield* RecordedStatements).statements;
				expect(statements[0]).toBe("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
				expect(statements[1]).toContain("set_config('statement_timeout'");
				expect(statements[1]).toContain("set_config('plan_cache_mode', 'force_custom_plan', true)");
				expect(statements.slice(2)).toHaveLength(2);
				expect(statements[2]).toMatch(/"user_id" = \$\d+ OR "user_id" IS NULL/);
				expect(statements[2]).not.toContain("COUNT(*)");
				expect(statements[2]).not.toContain("OFFSET");
				expect(statements[2]).toMatch(/t0\."id" COLLATE "C" ASC\s+LIMIT/);
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"returns an empty cursor page directly",
		() => {
			const recipe = allCollectionsRecipe;
			const recipeRequest = {
				arguments: {},
				source: { kind: "inline", document: recipe.document } as const,
				pages: Object.fromEntries(
					Object.entries(recipe.document.queries).flatMap(([key, query]) =>
						queryPaging(query) === null ? [] : [[key, { limit: 1 }]],
					),
				),
			};
			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const response = yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					recipeRequest,
					"internal",
				);

				expect(Result.getOrThrow(recipe.decode(response))).toEqual({
					items: [],
					pageInfo: { limit: 1, hasMore: false, nextCursor: null },
				});
			});
		},
		testTimeout,
	);
});

layer(
	makeServiceLayer(
		Effect.succeed([
			{ o2: "entity-1", o1: "duplicate", f0v: "entity-1", o0: "2026-08-10T00:00:00.000000Z" },
			{ o1: null, o2: "entity-2", f0v: "entity-2", o0: "2026-08-09T00:00:00.000000Z" },
		]),
	),
)((test) => {
	test.effect(
		"returns a cursor from the last returned row and compiles mixed keyset orders",
		() => {
			const entity = table("entity", "entity");
			const query = rows(entity, {
				limit: 1,
				fields: [field("id", column(entity, "id"))],
				orderBy: [descending(column(entity, "createdAt")), ascending(column(entity, "name"))],
			});

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const firstExecution = yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: { queries: { entities: query } } } },
					"internal",
				);
				const result = firstExecution.data["entities"];
				if (result?.type !== "rows" || result.pageInfo.nextCursor === null) {
					throw new Error("Expected rows cursor");
				}
				expect(result.items).toEqual([{ id: "entity-1" }]);
				expect(result.pageInfo).toEqual<unknown>({
					limit: 1,
					hasMore: true,
					nextCursor: anyOf(String),
				});

				yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{
						pages: { entities: { after: result.pageInfo.nextCursor } },
						source: {
							kind: "inline",
							document: {
								queries: {
									entities: { ...query, output: { ...query.output, pagination: { limit: 1 } } },
								},
							},
						},
					},
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				const statement = statements[5];
				expect(statement).toContain(" < ");
				expect(statement).toContain(" > ");
				expect(statement).toContain("IS NOT DISTINCT FROM");
				expect(statement).toContain('COLLATE "C"');
				expect(statement).not.toContain("OFFSET");
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"rejects malformed cursor envelopes before row SQL",
		() => {
			const entity = table("entity", "entity");

			return Effect.gen(function* () {
				const cases = [
					"not+base64url",
					...(yield* Effect.forEach(
						[
							{ version: 2, values: [] },
							{ version: 1, values: [] },
							{ version: 1, values: [{ value: 1, kind: "number" }] },
							{ version: 1, values: [{ value: 1, kind: "text" }] },
						],
						encodeCursor,
					)),
				];
				const service = yield* RyotQLService;
				for (const after of cases) {
					const exit = yield* Effect.exit(
						service.executeForUser(
							"user-1",
							null,
							"kernel",
							{
								pages: { entities: { after: after } },
								source: {
									kind: "inline",
									document: { queries: { entities: rows(entity, { limit: 1, fields: [] }) } },
								},
							},
							"internal",
						),
					);
					expect(exit._tag).toBe("Failure");
				}
				const statements = yield* (yield* RecordedStatements).statements;
				expect(statements).toHaveLength(cases.length * 2);
				expect(
					statements.every(
						(statement) => statement.startsWith("SET ") || statement.includes("set_config("),
					),
				).toBe(true);
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"validates the complete document before opening a transaction",
		() => {
			const collectionQuery = getCollectionsQuery();
			const invalid = {
				queries: {
					valid: collectionQuery,
					invalid: { ...collectionQuery, from: { table: "auth", alias: "auth" } },
				},
			};
			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const error = yield* Effect.flip(
					service.executeForUser(
						"user-1",
						null,
						"kernel",
						{ source: { kind: "inline", document: invalid } },
						"internal",
					),
				);

				expect(error).toMatchObject({ reason: { code: "invalid-query" } });
				const statements = yield* (yield* RecordedStatements).statements;
				expect(statements).toEqual([]);
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"distinguishes demo-protected reads from invalid queries before opening a transaction",
		() => {
			const backup = table("backupRun", "backup");
			const integration = table("integration", "integration");
			const protectedDocuments = [
				{ queries: { runs: rows(backup, { fields: [field("id", column(backup, "id"))] }) } },
				{
					queries: {
						integrations: rows(integration, {
							fields: [],
							where: isNotNull(column(integration, "providerSpecifics")),
						}),
					},
				},
			];
			const invalid = {
				queries: {
					runs: rows(backup, { fields: [field("id", column(backup, "id"))] }),
					secret: rows(integration, { fields: [field("secret", column(integration, "secret"))] }),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				for (const candidate of protectedDocuments) {
					const error = yield* Effect.flip(
						service.executeForUser(
							"user-1",
							null,
							"kernel",
							{ source: { kind: "inline", document: candidate } },
							"internal",
							"demo",
						),
					);
					expect(error).toBeInstanceOf(DemoOperationProtected);
					expect(error).toMatchObject({ reason: { code: "demo-operation-protected" } });
				}
				const error = yield* Effect.flip(
					service.executeForUser(
						"user-1",
						null,
						"kernel",
						{ source: { kind: "inline", document: invalid } },
						"internal",
						"demo",
					),
				);
				expect(error).toBeInstanceOf(RyotQLBadRequest);
				expect(error).toMatchObject({ reason: { code: "invalid-query" } });
				const statements = yield* (yield* RecordedStatements).statements;
				expect(statements).toEqual([]);
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"preserves standard detail access and safe demo integration wildcards",
		() => {
			const integration = table("integration", "integration");
			const details = {
				queries: {
					integrations: rows(integration, {
						fields: [
							field("webhookToken", column(integration, "webhookToken")),
							field("providerSpecifics", column(integration, "providerSpecifics")),
						],
					}),
				},
			};
			const summary = {
				queries: { integrations: rows(integration, { fields: [star(integration)] }) },
			};
			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: details } },
					"internal",
					"standard",
				);
				yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: summary } },
					"internal",
					"demo",
				);
				const statements = yield* (yield* RecordedStatements).statements;
				expect(statements[2]).toContain('"webhook_token"');
				expect(statements[2]).toContain('"client_provider_specifics"');
				expect(statements[5]).toContain('"name"');
				expect(statements[5]).not.toContain('"webhook_token"');
				expect(statements[5]).not.toContain('"client_provider_specifics"');
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"keeps plugin audience restrictions independent of credential class",
		() => {
			const backup = table("backupRun", "backup");
			const integration = table("integration", "integration");
			const user = {
				image: null,
				name: "User",
				id: UserId.make("user-1"),
				email: "user@example.com",
				accountUserId: UserId.make("user-1"),
				preferences: {
					weekStart: null,
					interfaceLocale: null,
					contentLanguage: null,
					reportingTimeZone: UTC,
					disableIntegrations: false,
					ratingScale: "hundred" as const,
				},
			};
			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				for (const accessClass of ["standard", "demo"] as const) {
					for (const candidate of [
						{ queries: { backups: rows(backup, { fields: [] }) } },
						{
							queries: {
								integrations: rows(integration, {
									fields: [field("token", column(integration, "webhookToken"))],
								}),
							},
						},
					]) {
						const error = yield* Effect.flip(
							service.executeForPluginAudience(
								user,
								{ source: { kind: "inline", document: candidate } },
								{
									accessClass,
									userId: user.id,
									writeAccess: "unattended",
									credential: { kind: "oauth", clientId: "ryot-web" },
								},
								false,
							),
						);
						expect(error).toBeInstanceOf(RyotQLBadRequest);
					}
				}
				const sandboxError = yield* Effect.flip(
					service.executeForUser(
						"user-1",
						null,
						"plugin",
						{
							source: {
								kind: "inline",
								document: { queries: { backups: rows(backup, { fields: [] }) } },
							},
						},
						"internal",
					),
				);
				expect(sandboxError).toBeInstanceOf(RyotQLBadRequest);
				const statements = yield* (yield* RecordedStatements).statements;
				expect(statements).toEqual([]);
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"collates text predicates and authorizes every joined table occurrence",
		() => {
			const root = table("entity", "root");
			const child = table("entity", "child");
			const document = {
				queries: {
					entities: rows(root, {
						fields: [],
						joins: [join("left", child, eq(column(root, "id"), column(child, "id")))],
						where: inArray(column(root, "name"), [literal("First"), literal("Second")]),
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				const statement = statements[2];
				expect(statement).toContain('LEFT JOIN (SELECT * FROM "entity"');
				expect(statement).not.toContain('COLLATE "C" IN');
				expect(statement?.match(/SELECT \* FROM "entity" WHERE/g)).toHaveLength(2);
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"applies user-only policies to navigation tables",
		() => {
			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: navigationRecipe.document } },
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				const savedViews = statements[3];
				expect(savedViews).toMatch(
					/FROM \(SELECT \* FROM "user_saved_view_effective" WHERE "user_id" = \$\d+\)/,
				);
				expect(savedViews).not.toContain('"user_saved_view_effective" WHERE ("user_id"');
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"applies installed-only and user-owned policies to plugin catalog tables",
		() => {
			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: pluginClientCatalogRecipe.document } },
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				const installations = statements[3];
				expect(installations).toMatch(
					/FROM \(SELECT \* FROM "plugin_installation" WHERE "user_id" = \$\d+ AND \(uninstalled_at IS NULL\)\)/,
				);
				expect(installations).toMatch(
					/INNER JOIN \(SELECT \* FROM "plugin" WHERE \("owner_user_id" = \$\d+ OR "owner_user_id" IS NULL\)\)/,
				);
				expect(installations).not.toContain('"plugin_installation" WHERE ("user_id"');
			});
		},
		testTimeout,
	);
});

layer(
	makeServiceLayer(
		Effect.succeed([
			{
				f2v: null,
				f2k: "null",
				f1k: "json",
				f0k: "text",
				f0v: "provider-1",
				f1v: { source: "alpha" },
			},
		]),
	),
)((test) => {
	test.effect(
		"allows authenticated reads of sandbox provider metadata and reconstructs JSON null",
		() => {
			const provider = table("sandboxProvider", "provider");
			const operation = table("sandboxProviderOperation", "operation");
			const plugin = table("plugin", "plugin");
			const document = {
				queries: {
					providers: rows(provider, {
						fields: [
							field("id", column(provider, "id")),
							field("information", column(provider, "information")),
							field("optionsSchema", column(operation, "optionsSchema")),
						],
						joins: [
							join("inner", operation, eq(column(provider, "id"), column(operation, "providerId"))),
							join("inner", plugin, eq(column(provider, "pluginId"), column(plugin, "id"))),
						],
						where: and(
							eq(column(provider, "rootEntitySchemaSlug"), literal("item")),
							eq(column(operation, "operation"), literal("search")),
							eq(column(plugin, "status"), literal("active")),
						),
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const response = yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				expect(statements[2]).toMatch(
					/FROM \(SELECT \* FROM "user_sandbox_provider" WHERE "user_id" = \$\d+\)/,
				);
				expect(statements[2]).toMatch(
					/INNER JOIN \(SELECT \* FROM "user_sandbox_provider_operation" WHERE "user_id" = \$\d+\)/,
				);
				expect(statements[2]).toMatch(
					/INNER JOIN \(SELECT \* FROM "plugin" WHERE \("owner_user_id" = \$\d+ OR "owner_user_id" IS NULL\)\)/,
				);
				expect(response.data["providers"]).toEqual({
					type: "rows",
					pageInfo: { limit: 20, hasMore: false, nextCursor: null },
					items: [{ id: "provider-1", optionsSchema: null, information: { source: "alpha" } }],
				});
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer(Effect.succeed([{ f0v: 4, f0k: "unexpected" }])))((test) => {
	test.effect(
		"rejects malformed runtime field kinds",
		() => {
			const entity = table("entity", "entity");
			const document = {
				queries: {
					entities: rows(entity, {
						fields: [field("score", jsonPath(column(entity, "properties"), "score"))],
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const exit = yield* Effect.exit(
					service.executeForUser(
						"user-1",
						null,
						"kernel",
						{ source: { kind: "inline", document: document } },
						"internal",
					),
				);

				expect(exit._tag).toBe("Failure");
			});
		},
		testTimeout,
	);
});

layer(
	makeServiceLayer(
		Effect.succeed([
			{
				m0: "3",
				m1: null,
				g0k: "date",
				totalGroups: "1",
				g0v: new Date("2026-08-01T00:00:00.000Z"),
			},
		]),
	),
)((test) => {
	test.effect(
		"returns plain and grouped aggregate values",
		() => {
			const entity = table("entity", "entity");
			const document = {
				queries: {
					totals: aggregate(entity, {
						measures: [
							measure("count", { function: "count" }),
							measure("total", { function: "sum", expr: literal(2) }),
						],
					}),
					grouped: aggregate(entity, {
						limit: 10,
						orderBy: [groupDescending("day"), measureDescending("count")],
						measures: [
							measure("count", { function: "count" }),
							measure("total", { function: "sum", expr: literal(2) }),
						],
						groupBy: [
							field(
								"day",
								dateBucket(column(entity, "createdAt"), {
									bucket: "day",
									timeZone: "America/New_York",
								}),
							),
						],
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const response = yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);
				const statements = yield* (yield* RecordedStatements).statements;
				const groupedStatement = statements.find((statement) => statement.includes('AS "g0v"'));

				expect(groupedStatement).toContain('date_trunc($1, t0."created_at", $2)');
				expect(groupedStatement).toContain('ORDER BY "g0v" DESC NULLS LAST, "m0" DESC NULLS LAST');
				expect(response.data["totals"]).toEqual({
					type: "aggregate",
					items: [{ count: 3, total: null }],
				});
				expect(response.data["grouped"]).toEqual({
					type: "aggregate",
					pageInfo: { limit: 10, hasMore: false, nextCursor: null },
					items: [{ count: 3, total: null, day: "2026-08-01T00:00:00.000Z" }],
				});
			});
		},
		testTimeout,
	);
});

layer(
	makeServiceLayer(
		Effect.succeed([
			{ m0: new Date("2026-08-02T00:00:00.000Z"), f0v: new Date("2026-08-02T00:00:00.000Z") },
		]),
	),
)((test) => {
	test.effect(
		"compares dates against kind-preserving maximum aggregates",
		() => {
			const event = table("event", "event");
			const latest = table("event", "latest");
			const occurredAt = column(event, "occurredAt");
			const latestOccurredAt = column(latest, "occurredAt");
			const document = {
				queries: {
					latest: aggregate(latest, {
						measures: [measure("latest", { function: "maximum", expr: latestOccurredAt })],
					}),
					events: rows(event, {
						fields: [field("occurredAt", occurredAt)],
						where: eq(occurredAt, maximum(latest, latestOccurredAt)),
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const response = yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				for (const statement of statements.slice(2)) {
					expect(statement).toContain("MAX(");
					expect(statement).not.toContain("double precision");
				}
				expect(response.data["latest"]).toEqual({
					type: "aggregate",
					items: [{ latest: "2026-08-02T00:00:00.000Z" }],
				});
				expect(response.data["events"]).toEqual({
					type: "rows",
					items: [{ occurredAt: "2026-08-02T00:00:00.000Z" }],
					pageInfo: { limit: 20, hasMore: false, nextCursor: null },
				});
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer(Effect.succeed([{ f0v: new Date("2026-09-25T00:00:00.000Z") }])))((test) => {
	test.effect(
		"compiles currentDate as UTC midnight comparable with cast dates",
		() => {
			const entity = table("entity", "entity");
			const document = {
				queries: {
					entities: rows(entity, {
						fields: [field("today", currentDate())],
						where: lte(
							castDate(jsonPath(column(entity, "properties"), "publishDate")),
							currentDate(),
						),
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const response = yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				const today = "(date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')";
				const statements = yield* (yield* RecordedStatements).statements;
				expect(statements[2]?.split(today).length).toBe(3);
				expect(statements[2]).toContain(`::timestamp with time zone FROM (SELECT `);
				expect(statements[2]).toContain(`cast_operand) <= ${today}`);
				expect(response.data["entities"]).toEqual({
					type: "rows",
					items: [{ today: "2026-09-25T00:00:00.000Z" }],
					pageInfo: { limit: 20, hasMore: false, nextCursor: null },
				});
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer(Effect.succeed([{ f0k: "text", f0v: "Discord configured" }])))((test) => {
	test.effect(
		"selects notification channel descriptions with text output",
		() => {
			const channel = table("notificationChannel", "channel");
			const document = {
				queries: {
					channels: rows(channel, {
						fields: [field("description", column(channel, "description"))],
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const response = yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				expect(response.data["channels"]).toEqual({
					type: "rows",
					items: [{ description: "Discord configured" }],
					pageInfo: { limit: 20, hasMore: false, nextCursor: null },
				});
			});
		},
		testTimeout,
	);
});

layer(
	makeServiceLayer(
		Effect.succeed([
			{
				f10v: "2",
				f7v: false,
				f11v: "95",
				f0k: "text",
				f1k: "text",
				f2k: "text",
				f3k: "text",
				f4k: "date",
				f5k: "date",
				f6k: "text",
				f8k: "json",
				f9k: "date",
				f3v: "theta",
				f1v: "example",
				f7k: "boolean",
				f10k: "number",
				f11k: "number",
				f6v: "test/example",
				f0v: "integration-1",
				f2v: "Example integration",
				f8v: { disableOnContinuousErrors: true },
				f4v: new Date("2026-08-01T10:00:00.000Z"),
				f5v: new Date("2026-08-07T12:00:00.000Z"),
				f9v: new Date("2026-08-07T10:00:00.000Z"),
			},
		]),
	),
)((test) => {
	test.effect(
		"selects integrations with useful output kinds",
		() => {
			const integration = table("integration", "integration");
			const document = {
				queries: {
					integrations: rows(integration, {
						fields: [
							field("id", column(integration, "id")),
							field("lot", column(integration, "lot")),
							field("name", column(integration, "name")),
							field("provider", column(integration, "provider")),
							field("createdAt", column(integration, "createdAt")),
							field("updatedAt", column(integration, "updatedAt")),
							field("packageId", column(integration, "packageId")),
							field("isDisabled", column(integration, "isDisabled")),
							field("extraSettings", column(integration, "extraSettings")),
							field("lastFinishedAt", column(integration, "lastFinishedAt")),
							field("minimumProgress", column(integration, "minimumProgress")),
							field("maximumProgress", column(integration, "maximumProgress")),
						],
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const response = yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				expect(response.data["integrations"]).toEqual({
					type: "rows",
					pageInfo: { limit: 20, hasMore: false, nextCursor: null },
					items: [
						{
							lot: "example",
							provider: "theta",
							isDisabled: false,
							minimumProgress: 2,
							id: "integration-1",
							maximumProgress: 95,
							packageId: "test/example",
							name: "Example integration",
							createdAt: "2026-08-01T10:00:00.000Z",
							updatedAt: "2026-08-07T12:00:00.000Z",
							lastFinishedAt: "2026-08-07T10:00:00.000Z",
							extraSettings: { disableOnContinuousErrors: true },
						},
					],
				});
			});
		},
		testTimeout,
	);
});

layer(
	makeServiceLayer(
		Effect.succeed([
			{
				f2v: true,
				f0k: "text",
				f1k: "text",
				f3k: "date",
				f4k: "date",
				f0v: "rule-1",
				f2k: "boolean",
				f1v: "review.created",
				f3v: new Date("2026-08-01T10:00:00.000Z"),
				f4v: new Date("2026-08-07T12:00:00.000Z"),
			},
		]),
	),
)((test) => {
	test.effect(
		"selects notification subscriptions with useful output kinds",
		() => {
			const subscription = table("notificationSubscription", "subscription");
			const document = {
				queries: {
					subscriptions: rows(subscription, {
						fields: [
							field("id", column(subscription, "id")),
							field("signalSchemaSlug", column(subscription, "signalSchemaSlug")),
							field("isActive", column(subscription, "isActive")),
							field("createdAt", column(subscription, "createdAt")),
							field("updatedAt", column(subscription, "updatedAt")),
						],
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const response = yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				expect(response.data["subscriptions"]).toEqual({
					type: "rows",
					pageInfo: { limit: 20, hasMore: false, nextCursor: null },
					items: [
						{
							id: "rule-1",
							isActive: true,
							signalSchemaSlug: "review.created",
							createdAt: "2026-08-01T10:00:00.000Z",
							updatedAt: "2026-08-07T12:00:00.000Z",
						},
					],
				});
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"authorizes notification channels in every query occurrence",
		() => {
			const root = table("notificationChannel", "root");
			const joined = table("notificationChannel", "joined");
			const included = table("notificationChannel", "included");
			const correlated = table("notificationChannel", "correlated");
			const document = {
				queries: {
					channels: rows(root, {
						fields: [],
						joins: [join("left", joined, eq(column(root, "id"), column(joined, "id")))],
						where: exists(correlated, { where: eq(column(correlated, "id"), column(root, "id")) }),
						include: [
							include(included, {
								limit: 1,
								key: "related",
								fields: [field("id", column(included, "id"))],
								orderBy: [ascending(column(included, "createdAt"))],
								where: eq(column(included, "id"), column(root, "id")),
							}),
						],
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				const statement = statements[2];
				expect(
					statement?.match(/SELECT \* FROM "notification_channel" WHERE "user_id" =/g),
				).toHaveLength(4);
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"authorizes integrations in every query occurrence",
		() => {
			const root = table("integration", "root");
			const joined = table("integration", "joined");
			const included = table("integration", "included");
			const correlated = table("integration", "correlated");
			const document = {
				queries: {
					integrations: rows(root, {
						fields: [],
						joins: [join("left", joined, eq(column(root, "id"), column(joined, "id")))],
						where: exists(correlated, { where: eq(column(correlated, "id"), column(root, "id")) }),
						include: [
							include(included, {
								limit: 1,
								key: "related",
								fields: [field("id", column(included, "id"))],
								orderBy: [ascending(column(included, "createdAt"))],
								where: eq(column(included, "id"), column(root, "id")),
							}),
						],
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				const statement = statements[2];
				expect(statement?.match(/SELECT \* FROM "integration" WHERE "user_id" =/g)).toHaveLength(4);
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"authorizes notification subscriptions in every query occurrence",
		() => {
			const root = table("notificationSubscription", "root");
			const joined = table("notificationSubscription", "joined");
			const included = table("notificationSubscription", "included");
			const correlated = table("notificationSubscription", "correlated");
			const document = {
				queries: {
					subscriptions: rows(root, {
						fields: [],
						joins: [join("left", joined, eq(column(root, "id"), column(joined, "id")))],
						where: exists(correlated, { where: eq(column(correlated, "id"), column(root, "id")) }),
						include: [
							include(included, {
								limit: 1,
								key: "related",
								fields: [field("id", column(included, "id"))],
								orderBy: [ascending(column(included, "createdAt"))],
								where: eq(column(included, "id"), column(root, "id")),
							}),
						],
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				const statement = statements[2];
				expect(
					statement?.match(/SELECT \* FROM "notification_subscription" WHERE "user_id" =/g),
				).toHaveLength(4);
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"constrains own and cross-user import run roots to the current user",
		() => {
			const own = table("importRun", "own");
			const crossUser = table("importRun", "crossUser");
			const document = {
				queries: {
					own: rows(own, {
						fields: [field("id", column(own, "id"))],
						where: eq(column(own, "id"), literal("own-run")),
					}),
					crossUser: rows(crossUser, {
						fields: [field("id", column(crossUser, "id"))],
						where: eq(column(crossUser, "id"), literal("cross-user-run")),
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const response = yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				for (const statement of statements.slice(2)) {
					expect(statement).toMatch(/FROM \(SELECT \* FROM "import_run" WHERE "user_id" = \$\d+\)/);
				}
				const empty = {
					items: [],
					type: "rows",
					pageInfo: { limit: 20, hasMore: false, nextCursor: null },
				};
				expect(response.data["own"]).toEqual<unknown>(empty);
				expect(response.data["crossUser"]).toEqual<unknown>(empty);
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"authorizes import runs and issues in every query occurrence",
		() => {
			const run = table("importRun", "run");
			const root = table("importIssue", "root");
			const left = table("importIssue", "left");
			const inner = table("importIssue", "inner");
			const included = table("importIssue", "included");
			const correlated = table("importIssue", "correlated");
			const document = {
				queries: {
					issues: rows(root, {
						fields: [field("id", column(root, "id"))],
						where: exists(correlated, {
							where: eq(column(correlated, "runId"), column(root, "runId")),
						}),
						joins: [
							join("inner", inner, eq(column(root, "runId"), column(inner, "runId"))),
							join("left", left, eq(column(root, "runId"), column(left, "runId"))),
							join("inner", run, eq(column(root, "runId"), column(run, "id"))),
						],
						include: [
							include(included, {
								limit: 1,
								key: "related",
								orderBy: [ascending(column(included, "id"))],
								fields: [field("id", column(included, "id"))],
								where: eq(column(included, "runId"), column(root, "runId")),
							}),
						],
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const response = yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				const statement = statements[2];
				expect(statement).toContain('INNER JOIN (SELECT * FROM "import_issue" WHERE EXISTS');
				expect(statement).toContain('LEFT JOIN (SELECT * FROM "import_issue" WHERE EXISTS');
				expect(statement).toMatch(/SELECT \* FROM "import_run" WHERE "user_id" = \$\d+/);
				expect(statement?.match(/SELECT \* FROM "import_issue" WHERE EXISTS/g)).toHaveLength(5);
				expect(statement).toMatch(
					/"import_run"\."id" = "import_issue"\."run_id" AND "import_run"\."user_id" = \$\d+/,
				);
				expect(response.data["issues"]).toEqual({
					items: [],
					type: "rows",
					pageInfo: { limit: 20, hasMore: false, nextCursor: null },
				});
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"applies plugin ownership to every allowed table occurrence",
		() => {
			const entity = table("entity", "entity");
			const event = table("event", "event");
			const correlatedEvent = table("event", "correlatedEvent");
			const relationship = table("relationship", "relationship");
			const includedRelationship = table("relationship", "includedRelationship");
			const document = {
				queries: {
					entities: rows(entity, {
						joins: [join("left", event, eq(column(event, "entityId"), column(entity, "id")))],
						include: [
							include(includedRelationship, {
								limit: 1,
								key: "relationships",
								orderBy: [ascending(column(includedRelationship, "id"))],
								fields: [field("id", column(includedRelationship, "id"))],
								where: eq(column(includedRelationship, "sourceEntityId"), column(entity, "id")),
							}),
						],
						fields: [
							field("eventId", column(event, "id")),
							field(
								"isLinked",
								exists(relationship, {
									where: eq(column(relationship, "sourceEntityId"), column(entity, "id")),
								}),
							),
							field(
								"hasEvent",
								exists(correlatedEvent, {
									where: eq(column(correlatedEvent, "entityId"), column(entity, "id")),
								}),
							),
						],
					}),
				},
			};

			return Effect.gen(function* () {
				const engine = yield* RyotQLEngine;
				yield* engine.executeForPlugin(
					{
						signalSchemaSlugs: [],
						entitySchemaSlugs: ["item"],
						pluginId: PluginId.make("example-id"),
						relationshipSchemaSlugs: ["example-link"],
						packageId: PluginPackageId.make("test/example"),
						pluginRevisionId: PluginRevisionId.make("example-revision"),
						eventSchemas: [{ entitySchemaSlug: "item", eventSchemaSlug: "review" }],
					},
					{ source: { kind: "inline", document: document } },
				);

				const statements = yield* (yield* RecordedStatements).statements;
				const statement = statements[2];
				expect(statement).toContain(
					'FROM (SELECT * FROM "entity" WHERE "user_id" IS NULL AND "entity_schema_plugin_id" =',
				);
				expect(statement).toContain(
					'FROM (SELECT * FROM "relationship" WHERE "relationship_schema_plugin_id" =',
				);
				expect(statement).toContain('LEFT JOIN (SELECT * FROM "event" WHERE EXISTS');
				expect(statement).toContain('"event"."event_schema_slug" =');
				expect(statement).toContain("event_scope_entity.entity_schema_slug =");
				expect(statement).toContain('FROM (SELECT * FROM "relationship" WHERE');
				expect(statement).not.toContain('"relationship" WHERE ("user_id"');
				expect(statement).not.toContain('"event" WHERE ("user_id"');
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"denies application tables to plugin execution before opening a transaction",
		() => {
			const plugin = table("plugin", "plugin");
			return Effect.gen(function* () {
				const engine = yield* RyotQLEngine;
				const error = yield* Effect.flip(
					engine.executeForPlugin(
						{
							eventSchemas: [],
							signalSchemaSlugs: [],
							entitySchemaSlugs: [],
							relationshipSchemaSlugs: [],
							pluginId: PluginId.make("example-id"),
							packageId: PluginPackageId.make("test/example"),
							pluginRevisionId: PluginRevisionId.make("example-revision"),
						},
						{
							source: {
								kind: "inline",
								document: { queries: { plugins: rows(plugin, { fields: [] }) } },
							},
						},
					),
				);

				expect(error).toMatchObject({ reason: { code: "invalid-query" } });
				const statements = yield* (yield* RecordedStatements).statements;
				expect(statements).toEqual([]);
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"replaces only pinned own definitions while preserving current effective foreign definitions",
		() =>
			Effect.gen(function* () {
				const service = yield* RyotQLService;
				const schema = table("entitySchema", "schema");
				yield* service.executeForUser(
					"user-1",
					null,
					"plugin",
					{
						source: {
							kind: "inline",
							document: {
								queries: {
									schemas: rows(schema, {
										fields: [
											field("owner", column(schema, "pluginId")),
											field("properties", column(schema, "propertiesSchema")),
										],
									}),
								},
							},
						},
					},
					"internal",
					"standard",
					{ pluginId: PluginId.make("own-id"), pluginRevisionId: PluginRevisionId.make("own-v1") },
				);
				const statements = yield* (yield* RecordedStatements).statements;
				const statement = statements[2];
				expect(statement).toContain('FROM "user_entity_schema" definition_read');
				expect(statement).toContain("definition_read.plugin_id IS DISTINCT FROM");
				expect(statement).toContain("UNION ALL SELECT");
				expect(statement).toContain('"definition_entity_schema" inner join "plugin_revision"');
				expect(statement).toContain('"plugin_revision"."plugin_id" =');
				expect(statement).toContain("available.is_definition_effective");
			}),
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"compiles admin reads without user policies and with admin-only fields",
		() => {
			const installation = table("pluginInstallation", "installation");
			const subscription = table("notificationSubscription", "subscription");
			const document = {
				queries: {
					subscriptions: rows(subscription, { fields: [star(subscription)] }),
					installations: rows(installation, { fields: [field("id", column(installation, "id"))] }),
				},
			};
			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				yield* service.executeForAdmin({ source: { kind: "inline", document: document } });
				yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				const [adminSubscriptions, adminInstallations] = statements.slice(2, 4);
				expect(adminSubscriptions).toContain('FROM (SELECT * FROM "notification_subscription") t0');
				expect(adminSubscriptions).toContain('t0."user_id" AS');
				expect(adminInstallations).toContain('FROM (SELECT * FROM "plugin_installation") t0');
				const [userSubscriptions, userInstallations] = statements.slice(6, 8);
				expect(userSubscriptions).not.toContain('t0."user_id" AS');
				expect(userInstallations).toContain("uninstalled_at IS NULL");
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"denies tables without an admin policy to admin execution before opening a transaction",
		() => {
			const entity = table("entity", "entity");
			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const error = yield* Effect.flip(
					service.executeForAdmin({
						source: {
							kind: "inline",
							document: { queries: { entities: rows(entity, { fields: [] }) } },
						},
					}),
				);

				expect(error).toMatchObject({ reason: { code: "invalid-query" } });
				const statements = yield* (yield* RecordedStatements).statements;
				expect(statements).toEqual([]);
			});
		},
		testTimeout,
	);
});

layer(
	makeServiceLayer(
		Effect.succeed([
			{ f1k: "json", f0k: "date", f1v: { rating: 5 }, f0v: new Date("2026-08-07T12:00:00.000Z") },
		]),
	),
)((test) => {
	test.effect(
		"preserves reserved result keys and non-text runtime kinds",
		() => {
			const entity = table("entity", "entity");
			const query = rows(entity, {
				fields: [
					field("__proto__", column(entity, "createdAt")),
					field("properties", column(entity, "properties")),
				],
			});
			const document: RyotQLDocument = { queries: Object.fromEntries([["__proto__", query]]) };
			const createdAt = new Date("2026-08-07T12:00:00.000Z");
			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const response = yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);
				const result = response.data["__proto__"];
				if (result?.type !== "rows") {
					throw new Error("Expected reserved query result");
				}
				const item = result.items[0];
				if (!item) {
					throw new Error("Expected reserved field result");
				}

				expect(Object.hasOwn(response.data, "__proto__")).toBe(true);
				expect(Object.hasOwn(item, "__proto__")).toBe(true);
				expect(item["__proto__"]).toBe(createdAt.toISOString());
				expect(item["properties"]).toEqual({ rating: 5 });
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"pushes typed JSON expressions into one rows statement",
		() => {
			const entity = table("entity", "entity");
			const scorePath = jsonPath(column(entity, "properties"), "details", "score");
			const tagsPath = jsonPath(column(entity, "properties"), "tags");
			const publishedPath = jsonPath(column(entity, "properties"), "publishedAt");
			const document = {
				queries: {
					entities: rows(entity, {
						fields: [
							field("score", castNumber(scorePath)),
							field("publishedAt", castDate(publishedPath)),
							field(
								"fallback",
								coalesce(jsonPath(column(entity, "properties"), "author"), literal("Unknown")),
							),
						],
						where: and(
							gte(castNumber(scorePath), literal(4)),
							contains(castText(jsonPath(column(entity, "properties"), "label")), literal("%_")),
							contains(tagsPath, literal(["featured"])),
							not(eq(castNumber(scorePath), literal(null))),
						),
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				const statement = statements[2];
				expect(statement).toContain("jsonb_extract_path");
				expect(statement).toContain("pg_input_is_valid");
				expect(statement).toContain(" ILIKE ");
				expect(statement).toContain(" @> ");
				expect(statements.slice(2)).toHaveLength(1);
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"compiles scalar text, conditional, and unary operations",
		() => {
			const entity = table("entity", "entity");
			const document = {
				queries: {
					entities: rows(entity, {
						fields: [
							field("concat", concat(column(entity, "name"), literal(" suffix"))),
							field(
								"conditional",
								conditional(
									eq(column(entity, "name"), literal("yes")),
									literal("yes"),
									literal("no"),
								),
							),
							field("title", titleCase(column(entity, "name"))),
							field("kebab", kebabCase(column(entity, "name"))),
							field("round", round(literal(1.5))),
							field("floor", floor(literal(1.5))),
							field("integer", integer(literal(-1.5))),
							field("notNull", isNotNull(column(entity, "name"))),
						],
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				const statement = statements[2];
				expect(statement).toContain("concat(");
				expect(statement).toContain("CASE WHEN");
				expect(statement).toContain("initcap(");
				expect(statement).toContain("btrim(lower(");
				expect(statement).toContain("round(");
				expect(statement).toContain("floor(");
				expect(statement).toContain("trunc(");
				expect(statement).toContain(" IS NOT NULL");
				expect(statement?.match(/regexp_replace\(/g)?.length).toBeGreaterThanOrEqual(4);
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	const entity = table("entity", "entity");
	const input = parameters({
		fields: {
			everything: {
				type: "boolean",
				defaultValue: false,
				label: "Everything",
				description: "Read every row",
			},
			slugs: {
				label: "Slugs",
				type: "enum-array",
				validation: { required: true },
				description: "Schema slugs to read",
				choices: { kind: "static", values: [{ value: "a" }, { value: "b" }, { value: "c" }] },
			},
		},
	});
	const everything = eq(input.value("everything"), literal(true));
	const document = {
		parameters: input.schema,
		queries: {
			entities: rows(entity, {
				fields: [field("label", conditional(everything, literal("all"), column(entity, "name")))],
				where: and(
					or(everything, eq(column(entity, "name"), literal("shown"))),
					inArray(column(entity, "entitySchemaSlug"), input.list("slugs")),
				),
			}),
		},
	};
	const statementFor = (values: { readonly slugs: string[]; readonly everything: boolean }) =>
		Effect.gen(function* () {
			const service = yield* RyotQLService;
			yield* service.executeForUser(
				"user-1",
				null,
				"kernel",
				{ arguments: values, source: { document, kind: "inline" } },
				"internal",
			);
			const statement = (yield* (yield* RecordedStatements).statements).at(-1);
			assert(statement);
			return statement;
		});

	test.effect(
		"folds argument toggles to constants, compares a one-member list by equality and binds a longer list as one array",
		() =>
			Effect.gen(function* () {
				const narrow = yield* statementFor({ slugs: ["a"], everything: false });
				const wide = yield* statementFor({ everything: true, slugs: ["a", "b", "c"] });

				expect(narrow).not.toContain("::boolean");
				expect(narrow).toContain("CASE WHEN false THEN");
				expect(narrow).toContain("t0.name = $");
				expect(narrow).toMatch(/t0\."entity_schema_slug" = \$\d+/);
				expect(narrow).not.toContain("ANY(");
				const listed = yield* statementFor({ everything: false, slugs: ["a", "b", "c"] });
				expect(listed).toMatch(/t0\."entity_schema_slug" = ANY\(\$\d+::text\[\]\)/);
				expect(yield* statementFor({ everything: false, slugs: ["a", "b"] })).toBe(listed);
				expect(wide).not.toContain("::boolean");
				expect(wide).toContain("CASE WHEN true THEN");
				expect(wide).not.toContain("t0.name =");
			}),
		testTimeout,
	);

	test.effect(
		"sorts nulls last only for nullable order expressions",
		() =>
			Effect.gen(function* () {
				const service = yield* RyotQLService;
				yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{
						source: {
							kind: "inline",
							document: {
								queries: {
									entities: rows(entity, {
										fields: [field("id", column(entity, "id"))],
										orderBy: [
											descending(column(entity, "createdAt")),
											descending(column(entity, "populatedAt")),
										],
									}),
								},
							},
						},
					},
					"internal",
				);
				const statement = (yield* (yield* RecordedStatements).statements).at(-1);
				assert(statement);
				expect(statement).toMatch(/t0\."created_at" DESC, t0\."populated_at" DESC NULLS LAST/);
			}),
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"resolves localized fields and emits translation-status SQL only when referenced",
		() => {
			const entity = table("entity", "entity");
			const localizedDocument = {
				queries: {
					entities: rows(entity, {
						where: contains(column(entity, "name"), literal("localized")),
						fields: [
							field("name", column(entity, "name")),
							field("properties", column(entity, "properties")),
						],
					}),
				},
			};
			const statusDocument = {
				queries: {
					entities: rows(entity, {
						fields: [field("translationStatus", column(entity, "translationStatus"))],
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				yield* service.executeForUser(
					"user-1",
					"es",
					"kernel",
					{ source: { kind: "inline", document: localizedDocument } },
					"internal",
				);
				yield* service.executeForUser(
					"user-1",
					"es",
					"kernel",
					{ source: { kind: "inline", document: statusDocument } },
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				const localizedStatement = statements[2];
				const statusStatement = statements[5];
				expect(localizedStatement).toContain("entity_translation");
				expect(localizedStatement).not.toContain("sandbox_provider");
				expect(statusStatement).toContain("entity_translation");
				expect(statusStatement).toContain("sandbox_provider");
			});
		},
		testTimeout,
	);
});

layer(
	makeServiceLayer(
		Effect.succeed([
			{
				f0k: "text",
				f0v: "Course",
				i0: {
					hasMore: true,
					items: [
						[
							"Module",
							true,
							{ position: 1 },
							null,
							{ hasMore: false, items: [["2026-08-07T12:00:00+00:00"]] },
						],
					],
				},
			},
		]),
	),
)((test) => {
	test.effect(
		"compiles and reconstructs nested correlated includes in one statement",
		() => {
			const course = table("entity", "course");
			const module = table("entity", "module");
			const completion = table("event", "completion");
			const courseModule = table("relationship", "courseModule");
			const completions = include(completion, {
				limit: 1,
				key: "completions",
				fields: [field("occurredAt", column(completion, "occurredAt"))],
				where: eq(column(completion, "entityId"), column(module, "id")),
				orderBy: [{ direction: "desc", expr: column(completion, "occurredAt") }],
			});
			const modules = include(courseModule, {
				limit: 1,
				key: "modules",
				include: [completions],
				orderBy: [{ direction: "asc", expr: column(module, "name") }],
				where: eq(column(courseModule, "sourceEntityId"), column(course, "id")),
				joins: [
					join("inner", module, eq(column(courseModule, "targetEntityId"), column(module, "id"))),
				],
				fields: [
					field("name", column(module, "name")),
					field("active", literal(true)),
					field("metadata", literal({ position: 1 })),
					field("optional", literal(null)),
				],
			});
			const document = {
				queries: {
					courses: rows(course, {
						include: [modules],
						fields: [field("name", column(course, "name"))],
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const response = yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				expect(statements.slice(2)).toHaveLength(1);
				expect(statements[2]?.match(/SELECT \* FROM "relationship" WHERE/g)).toHaveLength(1);
				expect(statements[2]?.match(/SELECT \* FROM "event" WHERE/g)).toHaveLength(1);
				expect(statements[2]).toContain("ROW_NUMBER() OVER");
				expect(statements[2]).toContain("jsonb_build_object");
				expect(statements[2]).toMatch(
					/ORDER BY (s\d+_)t1\.name COLLATE "C" ASC, \1t1\."id" COLLATE "C" ASC, \1t0\."id" COLLATE "C" ASC\s+LIMIT/,
				);
				const courses = response.data["courses"];
				if (courses?.type !== "rows") {
					throw new Error("Expected courses rows result");
				}
				expect(courses.items).toEqual([
					{
						name: "Course",
						modules: {
							pageInfo: { limit: 1, hasMore: true },
							items: [
								{
									active: true,
									name: "Module",
									optional: null,
									metadata: { position: 1 },
									completions: {
										pageInfo: { limit: 1, hasMore: false },
										items: [{ occurredAt: "2026-08-07T12:00:00.000Z" }],
									},
								},
							],
						},
					},
				]);
			});
		},
		testTimeout,
	);
});

layer(
	makeServiceLayer(
		Effect.succeed([
			{
				f2v: 0,
				f3v: 0,
				f0v: true,
				f1v: null,
				f4v: null,
				f5v: null,
				f1k: "null",
				f4k: "null",
				f5k: "null",
				f6v: "none",
				f6k: "text",
				f2k: "number",
				f3k: "number",
				f0k: "boolean",
			},
		]),
	),
)((test) => {
	test.effect(
		"compiles correlated scalar expressions with authorized query sets",
		() => {
			const entity = table("entity", "entity");
			const event = table("event", "event");
			const related = { where: eq(column(event, "entityId"), column(entity, "id")) };
			const eventCount = count(event, related);
			const document = {
				queries: {
					entities: rows(entity, {
						fields: [
							field("hasEvents", exists(event, related)),
							field(
								"latest",
								first(event, {
									...related,
									select: column(event, "occurredAt"),
									orderBy: [ascending(column(event, "occurredAt"))],
								}),
							),
							field("count", eventCount),
							field("distinct", countDistinct(event, column(event, "entityId"), related)),
							field("sum", sum(event, literal(2), related)),
							field("ratio", divide(eventCount, literal(0))),
							field(
								"fallback",
								coalesce(
									first(event, {
										...related,
										select: column(event, "id"),
										orderBy: [ascending(column(event, "id"))],
									}),
									literal("none"),
								),
							),
						],
					}),
				},
			};

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const response = yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				const statement = statements[2];
				expect(statement).toContain("EXISTS (SELECT 1");
				expect(statement).toContain("COUNT(DISTINCT");
				expect(statement).toContain("SUM(");
				expect(statement).toContain("NULLIF");
				expect(statement?.match(/SELECT \* FROM "event" WHERE/g)?.length).toBeGreaterThan(0);
				const entities = response.data["entities"];
				if (entities?.type !== "rows") {
					throw new Error("Expected entities rows result");
				}
				expect(entities.items[0]).toEqual({
					count: 0,
					sum: null,
					ratio: null,
					distinct: 0,
					latest: null,
					hasEvents: true,
					fallback: "none",
				});
			});
		},
		testTimeout,
	);
});

layer(
	makeServiceLayer(
		Effect.succeed([
			{ f1v: 2, o1v: "entity-1", f0v: "2026-10-01T12:00:00.000Z", o0v: "2026-10-01T12:00:00.000Z" },
		]),
	),
)((test) => {
	test.effect(
		"compiles JSON array operators into element subqueries",
		() => {
			const entity = table("entity", "entity");
			const schedule = jsonPath(column(entity, "properties"), "slots");
			const startsAt = castDate(jsonPath(jsonElement(), "startsAt"));
			const upcoming = gt(startsAt, castDate(literal("2026-09-01T00:00:00.000Z")));
			const nextStartsAt = jsonArrayFirst(schedule, {
				where: upcoming,
				select: startsAt,
				orderBy: [ascending(startsAt)],
			});
			const document = {
				queries: {
					entities: rows(entity, {
						orderBy: [ascending(nextStartsAt)],
						where: jsonArrayExists(schedule, upcoming),
						fields: [
							field("nextStartsAt", nextStartsAt),
							field("upcomingCount", jsonArrayCount(schedule, upcoming)),
						],
					}),
				},
			} satisfies RyotQLDocument;

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				const response = yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				const statements = yield* (yield* RecordedStatements).statements;
				const statement = statements[2];
				expect(statement).toContain("jsonb_array_elements");
				expect(statement).toContain("EXISTS (SELECT 1 FROM jsonb_array_elements");
				expect(statement).toContain("LIMIT 1");
				expect(statement).toContain("COUNT(*)::double precision");
				expect(statement).toContain("ELSE '[]'::jsonb");
				const entities = response.data["entities"];
				if (entities?.type !== "rows") {
					throw new Error("Expected entities rows result");
				}
				expect(entities.items).toEqual([
					{ upcomingCount: 2, nextStartsAt: "2026-10-01T12:00:00.000Z" },
				]);
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer())((test) => {
	test.effect(
		"compiles JSON elements joins as guarded laterals with internal aliases and ordinal tie-breakers",
		() => {
			const entity = table("entity", "entity");
			const child = table("entity", "child");
			const peer = table("entity", "peer");
			const items = (from: typeof entity) => jsonPath(column(from, "properties"), "items");
			const element = jsonElementsJoin("inner", 'element"; DROP TABLE entity; --)', items(entity));
			const childElement = jsonElementsJoin("left", "childElement", items(child));
			const peerElement = jsonElementsJoin("inner", "peerElement", items(peer));
			const document = {
				queries: {
					entities: rows(entity, {
						joins: [element],
						include: [
							include(child, {
								limit: 5,
								key: "children",
								joins: [childElement],
								orderBy: [ascending(column(child, "id"))],
								where: eq(column(child, "id"), column(entity, "id")),
								fields: [field("ordinal", column(childElement, "ordinal"))],
							}),
						],
						fields: [
							field("value", column(element, "value")),
							field(
								"first",
								first(peer, {
									joins: [peerElement],
									select: column(peerElement, "value"),
									orderBy: [ascending(column(peer, "id"))],
									where: eq(column(peer, "id"), column(entity, "id")),
								}),
							),
						],
					}),
				},
			} satisfies RyotQLDocument;

			return Effect.gen(function* () {
				const service = yield* RyotQLService;
				yield* service.executeForUser(
					"user-1",
					null,
					"kernel",
					{ source: { kind: "inline", document: document } },
					"internal",
				);

				const statement = (yield* (yield* RecordedStatements).statements)[2];
				expect(statement).not.toContain("DROP TABLE");
				expect(statement).not.toContain("childElement");
				expect(statement).not.toContain("peerElement");
				expect(statement).toContain(
					"CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(",
				);
				expect(statement).toContain(
					`ELSE '[]'::jsonb END) WITH ORDINALITY AS t1("value", "ordinal")`,
				);
				expect(statement).toContain(`NULLIF(t1."value", 'null'::jsonb)`);
				expect(statement).toMatch(
					/LEFT JOIN LATERAL jsonb_array_elements\(CASE WHEN jsonb_typeof\(.+ELSE '\[\]'::jsonb END\) WITH ORDINALITY AS s\d+_t1\("value", "ordinal"\) ON true/,
				);
				expect(statement?.match(/LEFT JOIN LATERAL/g)).toHaveLength(1);
				expect(statement).toMatch(
					/ORDER BY t0\."id" COLLATE "C" ASC, t1\."ordinal" ASC\s+LIMIT \$\d+/,
				);
				expect(statement).toMatch(
					/ORDER BY (s\d+_)t0\."id" COLLATE "C" ASC, \1t1\."ordinal" ASC NULLS LAST\s+LIMIT \$\d+/,
				);
				expect(statement).toMatch(
					/ORDER BY (s\d+_)t0\."id" COLLATE "C" ASC, \1t1\."ordinal" ASC LIMIT 1/,
				);
			});
		},
		testTimeout,
	);
});

layer(makeServiceLayer(Effect.fail(new DbError({ code: "57014", message: "statement timeout" }))))(
	(test) => {
		test.effect(
			"maps statement timeouts to a bad request",
			() =>
				Effect.gen(function* () {
					const service = yield* RyotQLService;
					const error = yield* Effect.flip(
						service.executeForUser(
							"user-1",
							null,
							"kernel",
							{ source: { kind: "inline", document: allCollectionsRecipe.document } },
							"internal",
						),
					);

					expect(error).toMatchObject({ reason: { limitMs: 30_000, code: "query-timeout" } });
				}),
			testTimeout,
		);
	},
);
