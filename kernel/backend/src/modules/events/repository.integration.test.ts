import { expect } from "bun:test";

import { PgClient } from "@effect/sql-pg";
import { DbError } from "@ryot-io/contract/errors";
import { EntityId, EventId, EventSchemaSlug, UserId } from "@ryot-io/contract/schema/brands";
import { derivedFake } from "@ryot-io/testing/fakes";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { sql } from "drizzle-orm";
import { Context, DateTime, Effect, Layer, Ref } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { WriteTransaction } from "#platform/db/write-transaction";
import * as tables from "#schema/tables/combined";
import { fakeDatabaseSession } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { EventsRepository } from "./repository";

class RecordedDatabaseCalls extends Context.Service<
	RecordedDatabaseCalls,
	{ readonly limits: Effect.Effect<ReadonlyArray<number>> }
>()("@ryot-io/kernel-backend/modules/events/repository.integration.test/RecordedDatabaseCalls") {}

const recordingDatabaseLayer = Layer.unwrap(
	Effect.gen(function* () {
		const limits = yield* Ref.make<ReadonlyArray<number>>([]);
		const database = fakeDatabaseSession({
			select: () => ({
				from: () => ({
					innerJoin: () => ({
						where: () => ({
							orderBy: () => ({
								limit: (limit: number) =>
									Ref.update(limits, (all) => [...all, limit]).pipe(Effect.as([])),
							}),
						}),
					}),
				}),
			}),
		});
		return Layer.merge(
			EventsRepository.layer.pipe(Layer.provide(database)),
			Layer.succeed(RecordedDatabaseCalls, { limits: Ref.get(limits) }),
		);
	}),
);

layer(
	EventsRepository.layer.pipe(Layer.provideMerge(isolatedDatabaseLayer("event_restore_inserts"))),
)((test) => {
	test.effect(
		"restores source events without changing history",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* EventsRepository;
				const restored = {
					id: "event-1",
					userId: "user-id",
					entityId: "entity-id",
					sessionEntityId: null,
					eventSchemaSlug: "review",
					eventSchemaPluginId: null,
					properties: { rating: 80 },
					createdAt: DateTime.toDateUtc(DateTime.makeUnsafe("2024-01-01T00:00:00.000Z")),
					updatedAt: DateTime.toDateUtc(DateTime.makeUnsafe("2024-02-01T00:00:00.000Z")),
					occurredAt: DateTime.toDateUtc(DateTime.makeUnsafe("2023-12-01T00:00:00.000Z")),
				};
				yield* session.run((db) =>
					db
						.insert(tables.user)
						.values({ id: "user-id", name: "Restore owner", email: "restore-owner@example.test" }),
				);
				yield* session.run((db) =>
					db
						.insert(tables.entity)
						.values({
							id: "entity-id",
							userId: "user-id",
							name: "Restored entity",
							entitySchemaSlug: "record",
						}),
				);
				yield* session.transaction(repository.insertMany([restored]));
				const rows = yield* session.run((db) => db.select().from(tables.event));
				expect(rows.map(({ revision, orderKey, orderCreatedAt, ...row }) => row)).toEqual([
					restored,
				]);
			}),
		testTimeout,
	);
});

layer(recordingDatabaseLayer)((test) => {
	test.effect(
		"uses a positive default limit for backup history",
		() =>
			Effect.gen(function* () {
				const repository = yield* EventsRepository;
				yield* repository.listUserEventsForBackup({ excluded: [], userId: UserId.make("user-id") });
				const limits = yield* (yield* RecordedDatabaseCalls).limits;
				expect(limits).toHaveLength(1);
				expect(limits[0]).toBeGreaterThan(0);
			}),
		testTimeout,
	);
});

layer(
	EventsRepository.layer.pipe(Layer.provideMerge(isolatedDatabaseLayer("event_repository_writes"))),
)((test) => {
	test.effect(
		"requires an active transaction for event writes",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* EventsRepository;
				const userId = UserId.make("event-write-owner");
				const entityId = EntityId.make("event-write-entity");
				yield* session.run((db) =>
					db
						.insert(tables.user)
						.values({ id: userId, name: "Event owner", email: "event-write@example.test" }),
				);
				yield* session.run((db) =>
					db
						.insert(tables.entity)
						.values({ id: entityId, name: "Source", entitySchemaSlug: "record" }),
				);
				const event = {
					userId,
					entityId,
					eventSchemaPluginId: null,
					properties: { rating: 5 },
					id: EventId.make("event-write"),
					propertiesSchema: { fields: {} },
					eventSchemaSlug: EventSchemaSlug.make("review"),
					eventSchemaName: { key: "test.review", namespace: "kernel" },
					occurredAt: DateTime.toDateUtc(DateTime.makeUnsafe("2026-10-01T00:00:00.000Z")),
				};
				const transactionError = yield* Effect.flip(
					repository.createEvent(new WriteTransaction(), event),
				);
				expect(transactionError).toBeInstanceOf(DbError);
			}),
		testTimeout,
	);
});

layer(
	EventsRepository.layer.pipe(Layer.provideMerge(isolatedDatabaseLayer("event_backup_exclusions"))),
)((test) => {
	test.effect(
		"omits excluded event schemas from backup history by exact owner",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* EventsRepository;
				yield* session.run((db) =>
					db
						.insert(tables.user)
						.values({ id: "user-id", name: "Backup owner", email: "backup-owner@example.test" }),
				);
				yield* session.run((db) =>
					db.insert(tables.entity).values([
						{ id: "library", name: "Library", userId: "user-id", entitySchemaSlug: "library" },
						{ id: "record", name: "Record", userId: "user-id", entitySchemaSlug: "record" },
					]),
				);
				const occurredAt = DateTime.toDateUtc(DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"));
				yield* session.run((db) =>
					db.insert(tables.event).values([
						{
							occurredAt,
							properties: {},
							userId: "user-id",
							entityId: "library",
							id: "event-checkpoint",
							eventSchemaSlug: "checkpoint",
						},
						{
							occurredAt,
							properties: {},
							userId: "user-id",
							entityId: "record",
							eventSchemaSlug: "checkpoint",
							id: "event-other-entity-schema",
						},
						{
							occurredAt,
							properties: {},
							userId: "user-id",
							id: "event-review",
							entityId: "library",
							eventSchemaSlug: "review",
						},
					]),
				);
				const ids = (
					excluded: Parameters<typeof repository.listUserEventsForBackup>[0]["excluded"],
				) =>
					Effect.map(
						repository.listUserEventsForBackup({ excluded, userId: UserId.make("user-id") }),
						(rows) => rows.map(({ id }) => id),
					);
				expect(
					yield* ids([{ pluginId: null, slug: "checkpoint", entitySchemaSlug: "library" }]),
				).toEqual(["event-other-entity-schema", "event-review"]);
				expect(
					yield* ids([{ slug: "checkpoint", pluginId: "plugin-id", entitySchemaSlug: "library" }]),
				).toEqual(["event-checkpoint", "event-other-entity-schema", "event-review"]);
			}),
		testTimeout,
	);
});

class RecordedQueries extends Context.Service<
	RecordedQueries,
	{
		readonly plans: (
			matching: (statement: string) => boolean,
		) => Effect.Effect<ReadonlyArray<string>, unknown>;
	}
>()("@ryot-io/kernel-backend/modules/events/repository.integration.test/RecordedQueries") {}

const explainingDatabaseLayer = Layer.unwrap(
	Effect.gen(function* () {
		const client = yield* PgClient.PgClient;
		const queries: Array<{ statement: string; params: undefined | ReadonlyArray<unknown> }> = [];
		const unsafe = (statement: string, params?: ReadonlyArray<unknown>) => {
			queries.push({ params, statement });
			return client.unsafe(statement, params);
		};
		const session = yield* DatabaseSession.make.pipe(
			Effect.provideService(PgClient.PgClient, derivedFake(client, { unsafe })),
		);
		return Layer.merge(
			Layer.succeed(DatabaseSession, session),
			Layer.succeed(RecordedQueries, {
				plans: (matching) =>
					Effect.forEach(
						queries.filter(({ statement }) => matching(statement)),
						({ params, statement }) =>
							Effect.map(
								client.unsafe<{ readonly "QUERY PLAN": string }>(`explain ${statement}`, params),
								(rows) => rows.map((row) => row["QUERY PLAN"]).join("\n"),
							),
					),
			}),
		);
	}),
);

layer(
	EventsRepository.layer.pipe(
		Layer.provideMerge(explainingDatabaseLayer),
		Layer.provideMerge(isolatedDatabaseLayer("event_source_lookup")),
	),
)((test) => {
	test.effect(
		"finds mutation sources and their referrers through indexes",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* EventsRepository;
				yield* session.run((db) =>
					db.execute(sql`
						insert into "user" (id, name, email) values ('source-user', 'Source owner', 'source@example.test');
					`),
				);
				yield* session.run((db) =>
					db.execute(sql`
						insert into entity (id, name, user_id, entity_schema_slug)
						select 'entity-' || g, 'Entity', 'source-user', 'record' from generate_series(1, 100) g
					`),
				);
				yield* session.run((db) =>
					db.execute(sql`
						insert into event (id, user_id, entity_id, event_schema_slug, occurred_at)
						select 'event-' || g, 'source-user', 'entity-' || (g % 100 + 1), 'review', now()
						from generate_series(1, 20000) g
					`),
				);
				yield* session.run((db) =>
					db.execute(sql`
						insert into event_reference (referencing_event_id, referenced_event_id, property)
						select 'event-' || g, 'event-' || (g - 1), 'about' from generate_series(2, 20000) g
					`),
				);
				yield* session.run((db) => db.execute(sql`analyze event, event_reference`));
				yield* session.transaction(
					repository.lockMutationReferences({ eventIds: [EventId.make("event-500")] }),
				);
				const plans = yield* (yield* RecordedQueries).plans((statement) =>
					statement.includes('"event_reference"'),
				);
				expect(plans).toHaveLength(1);
				expect(plans[0]).not.toContain("Seq Scan");
				expect(plans[0]).toContain("Index Scan using event_pkey on event");
				expect(plans[0]).toContain("event_reference_referenced_event_id_idx");
			}),
		testTimeout,
	);
});
