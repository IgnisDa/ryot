import { DbError } from "@ryot-io/contract/errors";
import {
	type AutomationEventDraft,
	AutomationEventSnapshot,
} from "@ryot-io/contract/modules/automations/lifecycle";
import type { EventWritePrecondition, ListedEvent } from "@ryot-io/contract/modules/events/schemas";
import {
	EntityId,
	EventId,
	EventSchemaSlug,
	PluginId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import type { Message } from "@ryot-io/i18n/message";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { jsonValueEquals, stableStringify } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { and, asc, eq, getTableColumns, gt, inArray, or, type SQL, sql } from "drizzle-orm";
import { Context, DateTime, Effect, Layer, Schema } from "effect";
import { chunksOf } from "effect/Array";

import { DefinitionCatalog } from "#modules/definitions/catalog";
import {
	type FoldEventRow,
	FoldMarks,
	type FoldSource,
	readFoldEvents,
} from "#modules/derived-values/marks";
import { STATEMENT_CHUNK_SIZE } from "#modules/entities/repository";
import { pluginIdWhere } from "#platform/db/definition-owner";
import { INSERT_BATCH_ROWS, insertRows } from "#platform/db/insert-many";
import { type PropertyRetirement, retireProperty } from "#platform/db/property-retirement";
import { DatabaseSession } from "#platform/db/session";
import type { WriteTransaction } from "#platform/db/write-transaction";
import * as schema from "#schema/tables/combined";

import {
	type ClearedEventReference,
	type EventPropertyReference,
	eventPropertyReferences,
	EventReferenceUnavailable,
	pendingReferenceClears,
} from "./event-references";

type EventIdentityInput = {
	readonly userId: UserId;
	readonly eventId: EventId;
	readonly expected?: undefined | EventWritePrecondition;
};

type EventRow = { readonly eventSchemaName: Message } & Pick<
	typeof schema.event.$inferSelect,
	| "id"
	| "entityId"
	| "createdAt"
	| "updatedAt"
	| "occurredAt"
	| "properties"
	| "eventSchemaSlug"
	| "sessionEntityId"
	| "eventSchemaPluginId"
>;

export const BACKUP_EVENT_PAGE_SIZE = 500;

export type BackupExcludedEventSchema = {
	readonly slug: string;
	readonly pluginId: null | string;
	readonly entitySchemaSlug: string;
};
export const RESTORE_EVENT_BATCH_SIZE = 1_000;

/** A plugin event schema, on entities of `entitySchemaSlug`, whose stored events a schema change retires. */
type RetiredEventSchema = {
	readonly slug: string;
	readonly pluginId: string;
	readonly entitySchemaSlug: string;
};

const createdEventSelection = {
	id: schema.event.id,
	entityId: schema.event.entityId,
	orderKey: schema.event.orderKey,
	createdAt: schema.event.createdAt,
	updatedAt: schema.event.updatedAt,
	occurredAt: schema.event.occurredAt,
	properties: schema.event.properties,
	orderCreatedAt: schema.event.orderCreatedAt,
	eventSchemaSlug: schema.event.eventSchemaSlug,
	sessionEntityId: schema.event.sessionEntityId,
	eventSchemaPluginId: schema.event.eventSchemaPluginId,
};

const toListedEvent = (row: EventRow): ListedEvent => ({
	id: EventId.make(row.id),
	properties: row.properties,
	eventSchemaName: row.eventSchemaName,
	entityId: EntityId.make(row.entityId),
	createdAt: row.createdAt.toISOString(),
	updatedAt: row.updatedAt.toISOString(),
	occurredAt: row.occurredAt.toISOString(),
	eventSchemaSlug: EventSchemaSlug.make(row.eventSchemaSlug),
	sessionEntityId: row.sessionEntityId ? EntityId.make(row.sessionEntityId) : undefined,
	eventSchemaPluginId:
		row.eventSchemaPluginId === null ? null : PluginId.make(row.eventSchemaPluginId),
});

const snapshotSelection = {
	...createdEventSelection,
	revision: schema.event.revision,
	entitySchemaSlug: schema.entity.entitySchemaSlug,
	entitySchemaPluginId: schema.entity.entitySchemaPluginId,
};

type EventSource = FoldSource & {
	readonly properties?: undefined | Readonly<Record<string, unknown>>;
};

type EventInsertRow = typeof schema.event.$inferInsert & {
	readonly id: string;
	readonly sessionEntityId: null | string;
	readonly eventSchemaPluginId: null | string;
};

type CreateEventInput = {
	readonly id: EventId;
	readonly userId: UserId;
	readonly occurredAt: Date;
	readonly entityId: EntityId;
	readonly eventSchemaName: Message;
	readonly propertiesSchema: PropertySchema;
	readonly eventSchemaSlug: EventSchemaSlug;
	readonly eventSchemaPluginId: null | string;
	readonly properties: Record<string, unknown>;
	readonly sessionEntityId?: EntityId | undefined;
	readonly order?: undefined | { readonly key: string; readonly createdAt: string };
};

const eventSourceOf = (row: {
	readonly userId: string;
	readonly entityId: string;
	readonly eventSchemaSlug: string;
	readonly eventSchemaPluginId: null | string;
	readonly sessionEntityId?: null | string | undefined;
}): EventSource => ({
	userId: row.userId,
	entityId: row.entityId,
	eventSchemaSlug: row.eventSchemaSlug,
	sessionEntityId: row.sessionEntityId ?? null,
	eventSchemaPluginId: row.eventSchemaPluginId,
});

const referenceMatches = (cleared: ReadonlyArray<ClearedEventReference>) =>
	sql`select r."referencingEventId" as id, array_agg(r.property) as properties
		from jsonb_to_recordset(${JSON.stringify(cleared)}::jsonb)
			as r("referencingEventId" text, property text, "referencedEventId" text)
		join event current on current.id = r."referencingEventId"
			and current.properties ->> r.property = r."referencedEventId"
		group by 1`;

const referenceKey = (referencingEventId: string, reference: EventPropertyReference) =>
	JSON.stringify([referencingEventId, reference.property, reference.referencedEventId]);

/** Locks the entity and session rows of event sources in ID order, before any event row. */
const lockEventReferences = (
	session: DatabaseSession["Service"],
	sources: ReadonlyArray<EventSource>,
) => {
	const ids = [
		...new Set(
			sources.flatMap((source) =>
				source.sessionEntityId ? [source.entityId, source.sessionEntityId] : [source.entityId],
			),
		),
	];
	return ids.length === 0
		? Effect.void
		: Effect.asVoid(
				session.run((db) =>
					db.execute(sql`select id from entity
						where id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
						order by id collate "C" for no key update`),
				),
			);
};

const eventSourceSelection = {
	userId: schema.event.userId,
	entityId: schema.event.entityId,
	sessionEntityId: schema.event.sessionEntityId,
	eventSchemaSlug: schema.event.eventSchemaSlug,
	eventSchemaPluginId: schema.event.eventSchemaPluginId,
};

export class EventsRepository extends Context.Service<EventsRepository>()(
	"@ryot-io/kernel-backend/modules/events/repository/EventsRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const requireTransaction = session.requireTransaction.pipe(
				Effect.mapError(
					() => new DbError({ message: "Event writes require an active transaction" }),
				),
			);
			const folds = yield* FoldMarks.make;
			const touchScopes = Effect.fn("EventsRepository.touchScopes")(function* (
				rows: ReadonlyArray<{
					userId: string;
					entityId: string;
					sessionEntityId: null | string;
					eventSchemaPluginId: null | string;
				}>,
			) {
				const scopes = new Map(
					rows.flatMap((row) =>
						[...new Set([row.entityId, row.sessionEntityId].filter((id) => id !== null))].map(
							(entityId) => {
								const id = sha256Hex(
									stableStringify([row.userId, row.eventSchemaPluginId, entityId]),
								);
								return [
									id,
									{
										id,
										entityId,
										userId: row.userId,
										eventSchemaPluginId: row.eventSchemaPluginId,
									},
								] as const;
							},
						),
					),
				);
				for (const [, scope] of [...scopes].sort(([a], [b]) => compareCodeUnits(a, b))) {
					yield* session.run((db) =>
						db
							.insert(schema.eventScope)
							.values({ ...scope, revision: 1 })
							.onConflictDoUpdate({
								target: schema.eventScope.id,
								set: { revision: sql`${schema.eventScope.revision} + 1` },
							}),
					);
				}
			});
			const sourcesForEvents = Effect.fn("EventsRepository.sourcesForEvents")(function* (
				eventIds: ReadonlyArray<EventId>,
				sources: ReadonlyArray<EventSource> = [],
			) {
				const ids = [...new Set(eventIds)].sort();
				if (ids.length === 0) {
					return sources;
				}
				const rows = yield* session.run((db) =>
					db
						.select(eventSourceSelection)
						.from(schema.event)
						.where(inArray(schema.event.id, ids))
						.unionAll(
							db
								.select(eventSourceSelection)
								.from(schema.eventReference)
								.innerJoin(
									schema.event,
									eq(schema.event.id, schema.eventReference.referencingEventId),
								)
								.where(inArray(schema.eventReference.referencedEventId, ids)),
						),
				);
				return [...sources, ...rows.map(eventSourceOf)];
			});
			const getEventForMutation = Effect.fn("EventsRepository.getEventForMutation")(function* (
				input: EventIdentityInput,
			) {
				const [row] = yield* readFoldEvents(
					session,
					sql`v.id = ${input.eventId} and v.user_id = ${input.userId}`,
				);
				return row ?? null;
			});
			const touchEventMutation = (
				transaction: WriteTransaction,
				input: { before: FoldEventRow; after: null | EventSource },
			) =>
				folds.mark(transaction, [
					{
						after: input.after,
						before: input.before,
						eventId: input.before.id,
						userId: input.before.userId,
					},
				]);
			/** Inserts events, skipping conflicting IDs, and returns the rows it inserted, each once. */
			const insertMany = Effect.fn("EventsRepository.insertMany")(function* <
				R extends EventInsertRow,
			>(rows: ReadonlyArray<R>) {
				if (rows.length === 0) {
					return [];
				}
				yield* lockEventReferences(session, rows.map(eventSourceOf));
				const inserted = yield* Effect.forEach(chunksOf(rows, INSERT_BATCH_ROWS), (chunk) =>
					session.run((db) =>
						insertRows(db, schema.event, chunk)
							.onConflictDoNothing()
							.returning({ id: schema.event.id }),
					),
				);
				const ids = new Set(inserted.flat().map(({ id }) => id));
				return rows.filter((row) => ids.delete(row.id));
			});
			const insertReferences = Effect.fn("EventsRepository.insertReferences")(function* (
				rows: ReadonlyArray<typeof schema.eventReference.$inferInsert>,
			) {
				yield* Effect.forEach(
					chunksOf(rows, INSERT_BATCH_ROWS),
					(chunk) => session.run((db) => insertRows(db, schema.eventReference, chunk)),
					{ discard: true },
				);
			});
			const writeReferences = Effect.fn("EventsRepository.writeReferences")(function* (
				transaction: WriteTransaction,
				rows: ReadonlyArray<{
					userId: string;
					eventId: string;
					indexed?: ReadonlyArray<EventPropertyReference>;
					references: ReadonlyArray<EventPropertyReference>;
				}>,
			) {
				const pending = new Set(
					pendingReferenceClears(transaction).map((cleared) =>
						referenceKey(cleared.referencingEventId, cleared),
					),
				);
				const references = rows.flatMap((row) => {
					const indexed = new Set(
						row.indexed?.map((reference) => referenceKey(row.eventId, reference)),
					);
					return row.references.flatMap((reference) => {
						const key = referenceKey(row.eventId, reference);
						return pending.has(key)
							? []
							: [
									{
										...reference,
										userId: row.userId,
										indexed: indexed.has(key),
										referencingEventId: row.eventId,
									},
								];
					});
				});
				if (references.length === 0) {
					return yield* Effect.void;
				}
				const unverified = references.filter((row) => !row.indexed);
				const targetIds = [...new Set(unverified.map((row) => row.referencedEventId))].sort();
				const targets =
					targetIds.length === 0
						? []
						: yield* session.run((db) =>
								db.execute<{ id: string; userId: string }>(
									sql`select id, user_id as "userId" from event
										where id in (select jsonb_array_elements_text(${JSON.stringify(targetIds)}::jsonb))
										order by id for key share`,
									"objects",
								),
							);
				const owners = new Map(targets.map((target) => [target.id, target.userId]));
				const unavailable = unverified.find(
					(row) =>
						row.referencedEventId === row.referencingEventId ||
						owners.get(row.referencedEventId) !== row.userId,
				);
				if (unavailable) {
					return yield* new EventReferenceUnavailable({
						message: `Event property '${unavailable.property}' references an event that does not exist`,
					});
				}
				return yield* insertReferences(
					references.map((row) => ({
						property: row.property,
						referencedEventId: row.referencedEventId,
						referencingEventId: row.referencingEventId,
					})),
				);
			});
			const clearReferences = Effect.fn("EventsRepository.clearReferences")(function* (
				transaction: WriteTransaction,
				cleared: ReadonlyArray<ClearedEventReference>,
			) {
				if (cleared.length === 0) {
					return;
				}
				yield* session.run((db) =>
					db.execute(sql`delete from event_reference r
						using jsonb_to_recordset(${JSON.stringify(cleared)}::jsonb)
							as c("referencingEventId" text, property text, "referencedEventId" text)
						where r.referencing_event_id = c."referencingEventId" and r.property = c.property
							and r.referenced_event_id = c."referencedEventId"`),
				);
				const matches = referenceMatches(cleared);
				const referrers = yield* readFoldEvents(
					session,
					sql`v.id in (select id from (${matches}) m)`,
				);
				if (referrers.length === 0) {
					return;
				}
				yield* lockEventReferences(session, referrers.map(eventSourceOf));
				const updatedAt = yield* DateTime.nowAsDate;
				yield* session.run((db) =>
					db.execute(sql`update event set properties = event.properties - m.properties,
						revision = event.revision + 1, updated_at = ${updatedAt}
						from (${matches}) m
						where event.id = m.id`),
				);
				yield* touchScopes(referrers);
				yield* folds.mark(
					transaction,
					referrers.map((before) => ({
						before,
						eventId: before.id,
						userId: before.userId,
						after: eventSourceOf(before),
					})),
				);
			});
			const releaseReferences = Effect.fn("EventsRepository.releaseReferences")(function* (
				transaction: WriteTransaction,
				eventId: string,
			) {
				const released = yield* session.run((db) =>
					db
						.delete(schema.eventReference)
						.where(eq(schema.eventReference.referencedEventId, eventId))
						.returning({
							property: schema.eventReference.property,
							referencedEventId: schema.eventReference.referencedEventId,
							referencingEventId: schema.eventReference.referencingEventId,
						}),
				);
				pendingReferenceClears(transaction).push(...released);
			});
			const listUserEventsForBackup = Effect.fn("EventsRepository.listUserEventsForBackup")(
				function* (input: {
					userId: UserId;
					limit?: number;
					afterId?: EventId | undefined;
					excluded: ReadonlyArray<BackupExcludedEventSchema>;
				}) {
					return yield* session.run((db) =>
						db
							.select({
								...getTableColumns(schema.event),
								entitySchemaSlug: schema.entity.entitySchemaSlug,
								entitySchemaPluginId: schema.entity.entitySchemaPluginId,
							})
							.from(schema.event)
							.innerJoin(schema.entity, eq(schema.entity.id, schema.event.entityId))
							.where(
								and(
									eq(schema.event.userId, input.userId),
									input.afterId ? gt(schema.event.id, input.afterId) : undefined,
									...input.excluded.map(
										(excluded) =>
											sql`not coalesce(${and(
												eq(schema.event.eventSchemaSlug, excluded.slug),
												eq(schema.entity.entitySchemaSlug, excluded.entitySchemaSlug),
												pluginIdWhere(schema.event.eventSchemaPluginId, excluded.pluginId),
												pluginIdWhere(schema.entity.entitySchemaPluginId, excluded.pluginId),
											)}, false)`,
									),
								),
							)
							.orderBy(asc(schema.event.id))
							.limit(input.limit ?? BACKUP_EVENT_PAGE_SIZE),
					);
				},
			);

			const createEvents = Effect.fn("EventsRepository.createEvents")(function* (
				transaction: WriteTransaction,
				inputs: ReadonlyArray<CreateEventInput>,
			) {
				yield* requireTransaction;
				if (inputs.length === 0) {
					return [];
				}
				const createdAt = yield* DateTime.nowAsDate;
				const inserted = yield* insertMany(
					inputs.map((input) => ({
						createdAt,
						id: input.id,
						updatedAt: createdAt,
						userId: input.userId,
						entityId: input.entityId,
						properties: input.properties,
						occurredAt: input.occurredAt,
						orderKey: input.order?.key ?? null,
						eventSchemaSlug: input.eventSchemaSlug,
						sessionEntityId: input.sessionEntityId ?? null,
						eventSchemaPluginId: input.eventSchemaPluginId,
						orderCreatedAt: input.order
							? DateTime.toDate(DateTime.makeUnsafe(input.order.createdAt))
							: null,
					})),
				);
				const insertedIds = new Set(inserted.map(({ id }) => id));
				const missing = inputs.filter((input) => !insertedIds.has(input.id));
				const existing =
					missing.length === 0
						? []
						: yield* session.run((db) =>
								db
									.select({ ...createdEventSelection, userId: schema.event.userId })
									.from(schema.event)
									.where(
										inArray(
											schema.event.id,
											missing.map(({ id }) => id),
										),
									),
							);
				const rows = new Map(
					[
						...inserted,
						...existing.filter((row) =>
							missing.some((input) => input.id === row.id && input.userId === row.userId),
						),
					].map((row) => [row.id, row]),
				);
				const created = [];
				for (const input of inputs) {
					const row = rows.get(input.id);
					if (!row) {
						return yield* new DbError({ message: "Event insert returned no row" });
					}
					if (
						row.entityId !== input.entityId ||
						row.eventSchemaSlug !== input.eventSchemaSlug ||
						row.eventSchemaPluginId !== input.eventSchemaPluginId ||
						row.sessionEntityId !== (input.sessionEntityId ?? null) ||
						row.occurredAt.toISOString() !== input.occurredAt.toISOString() ||
						!jsonValueEquals(row.properties, input.properties)
					) {
						return yield* new DbError({ message: "Conflicting event command identity" });
					}
					created.push(toListedEvent({ ...row, eventSchemaName: input.eventSchemaName }));
				}
				const fresh = inputs.filter((input) => insertedIds.has(input.id));
				yield* writeReferences(
					transaction,
					fresh.map((input) => ({
						eventId: input.id,
						userId: input.userId,
						references: eventPropertyReferences(input.propertiesSchema, input.properties),
					})),
				);
				if (fresh.length > 0) {
					yield* touchScopes(
						fresh.map((input) => ({ ...input, sessionEntityId: input.sessionEntityId ?? null })),
					);
					yield* folds.mark(
						transaction,
						fresh.map((input) => ({
							before: null,
							eventId: input.id,
							userId: input.userId,
							after: eventSourceOf(input),
						})),
					);
				}
				return created;
			});
			const createEvent = (transaction: WriteTransaction, input: CreateEventInput) =>
				Effect.flatMap(createEvents(transaction, [input]), ([created]) =>
					created
						? Effect.succeed(created)
						: new DbError({ message: "Event insert returned no row" }),
				);

			const listUserDataEventReferences = Effect.fn("EventsRepository.listUserDataEventReferences")(
				function* (input: { userId: UserId; entityIds: ReadonlyArray<EntityId> }) {
					const rows = (yield* Effect.forEach(
						chunksOf(input.entityIds, STATEMENT_CHUNK_SIZE),
						(ids) =>
							session.run((db) =>
								db
									.select({
										id: schema.event.id,
										entityId: schema.event.entityId,
										sessionEntityId: schema.event.sessionEntityId,
									})
									.from(schema.event)
									.where(
										and(
											eq(schema.event.userId, input.userId),
											or(
												inArray(schema.event.entityId, ids),
												inArray(schema.event.sessionEntityId, ids),
											),
										),
									)
									.orderBy(asc(schema.event.id)),
							),
					)).flat();
					return [
						...new Map(
							rows.map((row) => [
								row.id,
								{
									id: EventId.make(row.id),
									entityId: EntityId.make(row.entityId),
									sessionEntityId:
										row.sessionEntityId === null ? null : EntityId.make(row.sessionEntityId),
								},
							]),
						).values(),
					].sort((left, right) => compareCodeUnits(left.id, right.id));
				},
			);
			const listSessionEventIds = Effect.fn("EventsRepository.listSessionEventIds")(
				function* (input: {
					userId: UserId;
					eventSchemaSlug: string;
					sessionEntityId: EntityId;
					eventSchemaPluginId: string;
				}) {
					return yield* session
						.run((db) =>
							db
								.select({ id: schema.event.id })
								.from(schema.event)
								.where(
									and(
										eq(schema.event.userId, input.userId),
										eq(schema.event.sessionEntityId, input.sessionEntityId),
										eq(schema.event.eventSchemaSlug, input.eventSchemaSlug),
										eq(schema.event.eventSchemaPluginId, input.eventSchemaPluginId),
									),
								)
								.orderBy(schema.event.id),
						)
						.pipe(Effect.map((rows) => rows.map((row) => EventId.make(row.id))));
				},
			);
			const getScopeRevision = Effect.fn("EventsRepository.getScopeRevision")(function* (input: {
				userId: UserId;
				entityId: EntityId;
				eventSchemaPluginId: string;
			}) {
				const [row] = yield* session.run((db) =>
					db
						.select({ revision: schema.eventScope.revision })
						.from(schema.eventScope)
						.where(
							eq(
								schema.eventScope.id,
								sha256Hex(
									stableStringify([input.userId, input.eventSchemaPluginId, input.entityId]),
								),
							),
						),
				);
				return row?.revision ?? 0;
			});
			const getEventOrder = Effect.fn("EventsRepository.getEventOrder")(function* (
				input: EventIdentityInput,
			) {
				const [row] = yield* session.run((db) =>
					db
						.select({
							revision: schema.event.revision,
							entityId: schema.event.entityId,
							sessionEntityId: schema.event.sessionEntityId,
							eventSchemaPluginId: schema.event.eventSchemaPluginId,
							key: sql<string>`coalesce(${schema.event.orderKey}, ${schema.event.id})`,
							createdAt: sql<string>`coalesce(${schema.event.orderCreatedAt}, ${schema.event.createdAt})::text`,
						})
						.from(schema.event)
						.where(and(eq(schema.event.id, input.eventId), eq(schema.event.userId, input.userId))),
				);
				return row
					? { ...row, createdAt: DateTime.formatIso(DateTime.makeUnsafe(row.createdAt)) }
					: null;
			});
			const listEventIdentitiesForEntities = Effect.fn(
				"EventsRepository.listEventIdentitiesForEntities",
			)(function* (entityIds: ReadonlyArray<EntityId>) {
				const ids = [...new Set(entityIds)].sort();
				if (ids.length === 0) {
					return [];
				}
				const rows = yield* session.run((db) =>
					db
						.select({ eventId: schema.event.id, userId: schema.event.userId })
						.from(schema.event)
						.where(
							or(inArray(schema.event.entityId, ids), inArray(schema.event.sessionEntityId, ids)),
						)
						.orderBy(asc(schema.event.userId), asc(schema.event.id)),
				);
				return [
					...new Map(rows.map((row) => [stableStringify([row.userId, row.eventId]), row])).values(),
				].map((row) => ({ userId: UserId.make(row.userId), eventId: EventId.make(row.eventId) }));
			});

			const deletePreparedEvent = Effect.fn("EventsRepository.deletePreparedEvent")(function* (
				transaction: WriteTransaction,
				input: EventIdentityInput & { expectedRevision: number },
			) {
				yield* requireTransaction;
				const current = yield* getEventForMutation(input);
				if (!current) {
					return null;
				}
				const streamKey = eventSourceOf(current);
				yield* lockEventReferences(session, yield* sourcesForEvents([input.eventId], [streamKey]));
				const [row] = yield* session.run((db) =>
					db
						.delete(schema.event)
						.where(
							and(
								eq(schema.event.id, input.eventId),
								eq(schema.event.userId, input.userId),
								eq(schema.event.revision, input.expectedRevision),
							),
						)
						.returning({ id: schema.event.id }),
				);
				if (row) {
					yield* touchScopes([current]);
					yield* touchEventMutation(transaction, { after: null, before: current });
					yield* releaseReferences(transaction, row.id);
				}

				return row ? EventId.make(row.id) : null;
			});

			const updatePreparedEvent = Effect.fn("EventsRepository.updatePreparedEvent")(function* (
				transaction: WriteTransaction,
				input: EventIdentityInput & {
					updatedAt: Date;
					expectedRevision: number;
					draft: AutomationEventDraft;
					propertiesSchema: PropertySchema;
					order?: null | undefined | { key: string; createdAt: string };
				},
			) {
				yield* requireTransaction;
				const current = yield* getEventForMutation(input);
				if (!current) {
					return null;
				}
				const beforeKey = eventSourceOf(current);
				const afterKey = eventSourceOf({
					...current,
					entityId: input.draft.entityId,
					sessionEntityId: input.draft.sessionEntityId,
				});
				yield* lockEventReferences(session, [beforeKey, afterKey]);
				const [row] = yield* session.run((db) =>
					db.execute<{ id: string }>(
						sql`
						update "event"
						set
							"updated_at" = ${input.updatedAt},
							"revision" = "revision" + 1,
							"order_key" = case when ${input.order !== undefined} then ${input.order?.key ?? null} else "order_key" end,
							"order_created_at" = case when ${input.order !== undefined} then ${input.order?.createdAt ?? null}::timestamptz else "order_created_at" end,
							"entity_id" = ${input.draft.entityId},
							"session_entity_id" = ${input.draft.sessionEntityId},
							"occurred_at" = ${DateTime.toDate(DateTime.makeUnsafe(input.draft.occurredAt))},
							"properties" = ${JSON.stringify(input.draft.properties)}::jsonb
						where "id" = ${input.eventId}
							and "user_id" = ${input.userId}
							and "revision" = ${input.expectedRevision}
						returning "id"
					`,
						"objects",
					),
				);
				if (row) {
					const indexed = yield* session.run((db) =>
						db
							.delete(schema.eventReference)
							.where(eq(schema.eventReference.referencingEventId, row.id))
							.returning({
								property: schema.eventReference.property,
								referencedEventId: schema.eventReference.referencedEventId,
							}),
					);
					yield* writeReferences(transaction, [
						{
							indexed,
							eventId: row.id,
							userId: input.userId,
							references: eventPropertyReferences(input.propertiesSchema, input.draft.properties),
						},
					]);
					yield* touchScopes([
						current,
						{
							...current,
							entityId: input.draft.entityId,
							sessionEntityId: input.draft.sessionEntityId,
						},
					]);
					yield* touchEventMutation(transaction, { after: afterKey, before: current });
				}

				return row ? EventId.make(row.id) : null;
			});

			const lockEventRows = Effect.fn("EventsRepository.lockEventRows")(function* (input: {
				userId: UserId;
				eventIds: ReadonlyArray<EventId>;
				sources?: ReadonlyArray<EventSource>;
			}) {
				const eventIds = [...new Set(input.eventIds)].sort();
				yield* lockEventReferences(session, yield* sourcesForEvents(eventIds, input.sources));
				if (eventIds.length === 0) {
					return [];
				}
				return yield* session.run((db) =>
					db
						.select({ id: schema.event.id })
						.from(schema.event)
						.where(and(eq(schema.event.userId, input.userId), inArray(schema.event.id, eventIds)))
						.orderBy(asc(schema.event.id))
						.for("update"),
				);
			});

			const lockMutationReferences = Effect.fn("EventsRepository.lockMutationReferences")(
				function* (input: {
					eventIds: ReadonlyArray<EventId>;
					sources?: ReadonlyArray<EventSource>;
				}) {
					yield* lockEventReferences(
						session,
						yield* sourcesForEvents(input.eventIds, input.sources),
					);
				},
			);

			const snapshotRows = (userId: UserId, eventIds: ReadonlyArray<EventId>) =>
				session.run((db) =>
					db
						.select(snapshotSelection)
						.from(schema.event)
						.innerJoin(schema.entity, eq(schema.entity.id, schema.event.entityId))
						.where(and(inArray(schema.event.id, [...eventIds]), eq(schema.event.userId, userId))),
				);
			const snapshotOf = Effect.fnUntraced(function* (
				row: Effect.Success<ReturnType<typeof snapshotRows>>[number],
			) {
				if (row.eventSchemaPluginId !== row.entitySchemaPluginId) {
					return yield* new DbError({
						message: "Persisted event owner does not match its containing entity",
					});
				}
				const event = yield* Schema.decodeUnknownEffect(AutomationEventSnapshot)({
					id: row.id,
					entityId: row.entityId,
					properties: row.properties,
					eventSchemaSlug: row.eventSchemaSlug,
					sessionEntityId: row.sessionEntityId,
					entitySchemaSlug: row.entitySchemaSlug,
					createdAt: row.createdAt.toISOString(),
					updatedAt: row.updatedAt.toISOString(),
					occurredAt: row.occurredAt.toISOString(),
					eventSchemaPluginId: row.eventSchemaPluginId,
					entitySchemaPluginId: row.entitySchemaPluginId,
				}).pipe(
					Effect.mapError(() => new DbError({ message: "Invalid persisted event snapshot" })),
				);
				return { snapshot: event, revision: row.revision };
			});
			const getEventSnapshot = Effect.fn("EventsRepository.getEventSnapshot")(function* (
				input: EventIdentityInput,
			) {
				const [row] = yield* snapshotRows(input.userId, [input.eventId]);
				return row ? yield* snapshotOf(row) : null;
			});
			const getEventSnapshots = Effect.fn("EventsRepository.getEventSnapshots")(function* (
				userId: UserId,
				eventIds: ReadonlyArray<EventId>,
			) {
				const rows = eventIds.length === 0 ? [] : yield* snapshotRows(userId, eventIds);
				const snapshots = new Map<string, Effect.Success<ReturnType<typeof snapshotOf>>>();
				for (const row of rows) {
					snapshots.set(row.id, yield* snapshotOf(row));
				}
				return snapshots;
			});
			const getEventOwners = Effect.fn("EventsRepository.getEventOwners")(function* (
				eventIds: ReadonlyArray<EventId>,
			) {
				const rows = yield* Effect.forEach(
					chunksOf([...new Set(eventIds)], STATEMENT_CHUNK_SIZE),
					(ids) =>
						session.run((db) =>
							db
								.select({
									id: schema.event.id,
									userId: schema.event.userId,
									eventSchemaPluginId: schema.event.eventSchemaPluginId,
								})
								.from(schema.event)
								.where(inArray(schema.event.id, ids)),
						),
				);
				return new Map(rows.flat().map(({ id, ...owner }) => [id, owner]));
			});
			const releaseReferencesTo = Effect.fnUntraced(function* (
				transaction: WriteTransaction,
				referenced: SQL | undefined,
			) {
				const released = yield* session.run((db) =>
					db
						.delete(schema.eventReference)
						.where(
							inArray(
								schema.eventReference.referencedEventId,
								db.select({ id: schema.event.id }).from(schema.event).where(referenced),
							),
						)
						.returning({
							property: schema.eventReference.property,
							referencedEventId: schema.eventReference.referencedEventId,
							referencingEventId: schema.eventReference.referencingEventId,
						}),
				);
				pendingReferenceClears(transaction).push(...released);
			});
			/**
			 * Releases the references to the events on `entityIds`, as entity or session, before a
			 * set-based delete of those entities cascades to the events.
			 */
			const releaseEntityEventReferences = Effect.fn(
				"EventsRepository.releaseEntityEventReferences",
			)(function* (transaction: WriteTransaction, entityIds: ReadonlyArray<EntityId>) {
				yield* requireTransaction;
				yield* releaseReferencesTo(
					transaction,
					or(
						inArray(schema.event.entityId, entityIds),
						inArray(schema.event.sessionEntityId, entityIds),
					),
				);
			});
			const hasLinkedEvents = Effect.fnUntraced(function* (pluginId: string, slug: string) {
				const [row] = yield* session.run((db) =>
					db
						.select({ id: schema.event.id })
						.from(schema.event)
						.innerJoin(
							schema.entity,
							or(
								eq(schema.entity.id, schema.event.entityId),
								eq(schema.entity.id, schema.event.sessionEntityId),
							),
						)
						.where(
							and(
								eq(schema.entity.entitySchemaPluginId, pluginId),
								eq(schema.entity.entitySchemaSlug, slug),
							),
						)
						.limit(1),
				);
				return row !== undefined;
			});
			const writeRetirement = Effect.fn("EventsRepository.writeRetirement")(function* (
				transaction: WriteTransaction,
				target: RetiredEventSchema,
				retirement: PropertyRetirement | { readonly kind: "type-removed" },
			) {
				yield* requireTransaction;
				const where = and(
					eq(schema.event.eventSchemaPluginId, target.pluginId),
					eq(schema.event.eventSchemaSlug, target.slug),
					sql`exists (
						select 1 from ${schema.entity} parent
						where parent.id = ${schema.event.entityId}
						and parent.entity_schema_plugin_id = ${target.pluginId}
						and parent.entity_schema_slug = ${target.entitySchemaSlug}
					)`,
				);
				if (retirement.kind === "type-removed") {
					yield* releaseReferencesTo(transaction, where);
					const deleted = yield* session.run((db) =>
						db.delete(schema.event).where(where).returning(eventSourceSelection),
					);
					yield* touchScopes(deleted);
					return deleted.length;
				}
				const rewritten = yield* retireProperty(
					session,
					{ where, table: schema.event, id: schema.event.id, properties: schema.event.properties },
					retirement,
					(properties, rewrite) =>
						session.run((db) =>
							db
								.update(schema.event)
								.set({ properties, revision: sql`${schema.event.revision} + 1` })
								.where(rewrite)
								.returning({ id: schema.event.id, ...eventSourceSelection }),
						),
				);
				if (retirement.kind !== "default-backfilled") {
					for (const chunk of chunksOf(
						rewritten.map(({ id }) => id),
						STATEMENT_CHUNK_SIZE,
					)) {
						yield* session.run((db) =>
							db
								.delete(schema.eventReference)
								.where(
									and(
										eq(schema.eventReference.property, retirement.property),
										inArray(schema.eventReference.referencingEventId, chunk),
									),
								),
						);
					}
				}
				yield* touchScopes(rewritten);
				return rewritten.length;
			});
			return {
				insertMany,
				createEvent,
				createEvents,
				lockEventRows,
				getEventOrder,
				getEventOwners,
				clearReferences,
				hasLinkedEvents,
				writeRetirement,
				insertReferences,
				getEventSnapshot,
				getScopeRevision,
				getEventSnapshots,
				deletePreparedEvent,
				updatePreparedEvent,
				listSessionEventIds,
				lockMutationReferences,
				listUserEventsForBackup,
				listUserDataEventReferences,
				releaseEntityEventReferences,
				absorbFoldValues: folds.absorb,
				listEventIdentitiesForEntities,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(DefinitionCatalog.layer),
	);
}
