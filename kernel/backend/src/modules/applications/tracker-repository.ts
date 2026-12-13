import type {
	DesignGrant,
	TrackerDefinition,
	TrackerGrant,
	TrackerRead,
} from "@ryot-io/contract/modules/applications/trackers";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { and, asc, desc, eq, gt, sql } from "drizzle-orm";
import { Effect } from "effect";

import type { DatabaseSession } from "#platform/db/session";
import { apikey } from "#schema/tables/auth";
import {
	personalEntry,
	personalItem,
	personalTracker,
	personalType,
} from "#schema/tables/trackers";

const pageSize = 40;
const entryColumns = {
	id: personalEntry.id,
	itemId: personalEntry.itemId,
	answers: personalEntry.answers,
	revision: personalEntry.revision,
	trackerId: personalEntry.trackerId,
	occurredAt: personalEntry.occurredAt,
};
const itemColumns = {
	id: personalItem.id,
	name: personalItem.name,
	revision: personalItem.revision,
	itemTypeId: personalItem.itemTypeId,
};
const entryTime = <T extends { occurredAt: Date }>(row: T) => ({
	...row,
	occurredAt: row.occurredAt.toISOString(),
});
const trackerWhere = (userId: UserId, id: string) =>
	and(eq(personalTracker.userId, userId), eq(personalTracker.id, id));
export const trackerRepository = (session: DatabaseSession["Service"]) => {
	const list = Effect.fnUntraced(function* (userId: UserId, actor = "owner") {
		const rows = yield* session.run((db) =>
			db
				.select({ definition: personalTracker.definition })
				.from(personalTracker)
				.where(
					and(
						eq(personalTracker.userId, userId),
						actor === "owner"
							? undefined
							: sql`${personalTracker.designGrant} is not null and coalesce('key:' || (${personalTracker.designGrant}->>'keyId'),'assistant') = ${actor}`,
					),
				)
				.orderBy(asc(personalTracker.id)),
		);
		return rows.map((row) => row.definition);
	});
	const define = Effect.fnUntraced(function* (
		userId: UserId,
		definition: TrackerDefinition,
		designGrant: null | DesignGrant = null,
	) {
		const { id, itemTypeId } = definition;
		yield* session.run((db) =>
			db.insert(personalType).values({ userId, id: itemTypeId }).onConflictDoNothing(),
		);
		yield* session.run((db) =>
			db
				.insert(personalTracker)
				.values({ id, userId, itemTypeId, definition, designGrant })
				.onConflictDoUpdate({
					target: [personalTracker.userId, personalTracker.id],
					set: {
						definition,
						designGrant,
						accessRevision: sql`${personalTracker.accessRevision}+1`,
					},
				}),
		);
	});

	const designAccess = Effect.fnUntraced(function* (userId: UserId, id: string) {
		const [row] = yield* session.run((db) =>
			db
				.select({
					grant: personalTracker.designGrant,
					definition: personalTracker.definition,
					revision: personalTracker.accessRevision,
				})
				.from(personalTracker)
				.where(trackerWhere(userId, id)),
		);
		return row;
	});
	const setDesignAccess = (
		userId: UserId,
		id: string,
		designGrant: null | DesignGrant,
		accessRevision: number,
	) =>
		session.run((db) =>
			db
				.update(personalTracker)
				.set({ designGrant, accessRevision })
				.where(trackerWhere(userId, id)),
		);
	const deleteEntry = (userId: UserId, id: string) =>
		session.run((db) =>
			db
				.delete(personalEntry)
				.where(and(eq(personalEntry.userId, userId), eq(personalEntry.id, id))),
		);
	const item = Effect.fnUntraced(function* (userId: UserId, id: string) {
		const [row] = yield* session.run((db) =>
			db
				.select(itemColumns)
				.from(personalItem)
				.where(and(eq(personalItem.userId, userId), eq(personalItem.id, id))),
		);
		return row;
	});
	const entry = Effect.fnUntraced(function* (userId: UserId, id: string) {
		const [row] = yield* session.run((db) =>
			db
				.select({
					...entryColumns,
					grant: personalEntry.grant,
					createdAt: personalEntry.createdAt,
					accessRevision: personalEntry.accessRevision,
				})
				.from(personalEntry)
				.where(and(eq(personalEntry.userId, userId), eq(personalEntry.id, id))),
		);
		return row;
	});
	const ownsKey = Effect.fnUntraced(function* (userId: UserId, keyId: string) {
		const [key] = yield* session.run((db) =>
			db
				.select({ id: apikey.id })
				.from(apikey)
				.where(
					and(
						eq(apikey.referenceId, userId),
						eq(apikey.id, keyId),
						eq(apikey.enabled, true),
						sql`nullif(trim(${apikey.name}),'') is not null and (${apikey.expiresAt} is null or ${apikey.expiresAt}>now())`,
					),
				),
		);
		return Boolean(key);
	});
	const setAccess = (
		userId: UserId,
		id: string,
		grant: null | TrackerGrant,
		accessRevision: number,
	) =>
		session.run((db) =>
			db
				.update(personalEntry)
				.set({ grant, accessRevision })
				.where(and(eq(personalEntry.id, id), eq(personalEntry.userId, userId))),
		);
	const sharedAnswers = Effect.fnUntraced(function* (userId: UserId, actor: string) {
		const rows = yield* session.run((db) =>
			db
				.select({
					name: personalItem.name,
					grant: personalEntry.grant,
					answers: personalEntry.answers,
					trackerId: personalEntry.trackerId,
					count: sql<number>`(select count(*)::int from personal_entry other where other.user_id=${personalEntry.userId} and other.tracker_id=${personalEntry.trackerId} and other.item_id=${personalEntry.itemId})`,
				})
				.from(personalEntry)
				.innerJoin(
					personalItem,
					and(
						eq(personalItem.userId, personalEntry.userId),
						eq(personalItem.id, personalEntry.itemId),
					),
				)
				.where(
					and(
						eq(personalEntry.userId, userId),
						sql`${personalEntry.grant} is not null and coalesce('key:' || (${personalEntry.grant}->>'keyId'),'assistant') = ${actor}`,
					),
				)
				.orderBy(desc(personalEntry.occurredAt), desc(personalEntry.id))
				.limit(pageSize),
		);
		return {
			entries: rows.map(({ name, grant, count, answers, trackerId }) => {
				const response = {
					trackerId,
					answers: Object.fromEntries(
						Object.entries(answers).filter(([id]) => grant?.fieldIds.includes(id)),
					),
				};
				return grant?.includeItem
					? { trackerId, item: { name, count }, answers: response.answers }
					: response;
			}),
		};
	});
	const saveItem = (row: typeof personalItem.$inferInsert) =>
		session.run((db) =>
			db
				.insert(personalItem)
				.values(row)
				.onConflictDoUpdate({
					target: [personalItem.userId, personalItem.id],
					set: { name: row.name, revision: row.revision },
				}),
		);
	const saveEntry = (row: typeof personalEntry.$inferInsert) =>
		session.run((db) =>
			db
				.insert(personalEntry)
				.values(row)
				.onConflictDoUpdate({
					target: [personalEntry.userId, personalEntry.id],
					set: {
						grant: null,
						itemId: row.itemId,
						answers: row.answers,
						revision: row.revision,
						occurredAt: row.occurredAt,
						accessRevision: sql`${personalEntry.accessRevision} + 1`,
					},
				}),
		);
	const merge = Effect.fnUntraced(function* (userId: UserId, id: string, into: string) {
		yield* session.run((db) =>
			db
				.update(personalEntry)
				.set({
					grant: null,
					itemId: into,
					revision: sql`${personalEntry.revision} + 1`,
					accessRevision: sql`${personalEntry.accessRevision} + 1`,
				})
				.where(and(eq(personalEntry.userId, userId), eq(personalEntry.itemId, id))),
		);
		yield* session.run((db) =>
			db.delete(personalItem).where(and(eq(personalItem.userId, userId), eq(personalItem.id, id))),
		);
	});
	const page = Effect.fnUntraced(function* (
		userId: UserId,
		definition: TrackerDefinition,
		query: typeof TrackerRead.Type,
		editing: undefined | Pick<typeof personalEntry.$inferSelect, "id" | "createdAt">,
	) {
		const { itemId, before, search, offset = 0 } = query;
		const itemScope = and(
			eq(personalItem.userId, userId),
			eq(personalItem.itemTypeId, definition.itemTypeId),
		);
		const scope = and(
			eq(personalEntry.userId, userId),
			eq(personalEntry.trackerId, definition.id),
			itemId ? eq(personalEntry.itemId, itemId) : undefined,
		);
		const byTime = [
			desc(personalEntry.occurredAt),
			desc(personalEntry.createdAt),
			desc(personalEntry.id),
		];
		const nameMatches = search
			? sql`strpos(lower(${personalItem.name}),lower(${search})) > 0`
			: undefined;
		const items = yield* session.run((db) =>
			db
				.select(itemColumns)
				.from(personalItem)
				.where(and(itemScope, nameMatches))
				.orderBy(asc(personalItem.name), asc(personalItem.id))
				.limit(pageSize + 1)
				.offset(offset),
		);
		const entries = yield* session.run((db) =>
			db
				.select({ ...entryColumns, itemName: personalItem.name })
				.from(personalEntry)
				.innerJoin(personalItem, and(itemScope, eq(personalItem.id, personalEntry.itemId)))
				.where(
					and(
						scope,
						search
							? sql`(${nameMatches} or exists (select 1 from jsonb_each_text(${personalEntry.answers}) a where strpos(lower(a.value),lower(${search})) > 0))`
							: undefined,
					),
				)
				.orderBy(...byTime)
				.limit(pageSize + 1)
				.offset(offset),
		);
		const [previous] =
			before && itemId && definition.hintFieldId
				? yield* session.run((db) =>
						db
							.select(entryColumns)
							.from(personalEntry)
							.where(
								and(
									scope,
									editing
										? sql`${personalEntry.id} <> ${editing.id} and (${personalEntry.occurredAt},${personalEntry.createdAt},${personalEntry.id}) < (${before}::timestamptz,${editing.createdAt.toISOString()}::timestamptz,${editing.id})`
										: sql`${personalEntry.occurredAt} <= ${before}::timestamptz`,
								),
							)
							.orderBy(...byTime)
							.limit(1),
					)
				: [];
		return {
			definition,
			items: items.slice(0, pageSize),
			previous: previous ? entryTime(previous) : null,
			entries: entries.slice(0, pageSize).map(entryTime),
			nextItems: items.length > pageSize ? offset + pageSize : null,
			nextEntries: entries.length > pageSize ? offset + pageSize : null,
		};
	});
	const exportItems = (userId: UserId, after: string) =>
		session.run((db) =>
			db
				.select(itemColumns)
				.from(personalItem)
				.where(and(eq(personalItem.userId, userId), gt(personalItem.id, after)))
				.orderBy(asc(personalItem.id))
				.limit(pageSize),
		);
	const exportEntries = (userId: UserId, after: string) =>
		session.run((db) =>
			db
				.select({ ...entryColumns, createdAt: personalEntry.createdAt })
				.from(personalEntry)
				.where(and(eq(personalEntry.userId, userId), gt(personalEntry.id, after)))
				.orderBy(asc(personalEntry.id))
				.limit(pageSize),
		);
	return {
		list,
		item,
		page,
		entry,
		merge,
		define,
		ownsKey,
		saveItem,
		saveEntry,
		setAccess,
		exportItems,
		deleteEntry,
		designAccess,
		sharedAnswers,
		exportEntries,
		setDesignAccess,
	};
};
