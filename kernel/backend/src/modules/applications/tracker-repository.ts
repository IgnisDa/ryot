import type {
	DesignGrant,
	TrackerDefinition,
	TrackerGrant,
	TrackerMatches,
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

export const JOURNAL_ID = "personal-journal";

export const displayAnswers = sql`
    select f->>'name' as label, case
        when t.id=${JOURNAL_ID} and f->>'id'='note' then 'note'
        when jsonb_typeof(e.answers->(f->>'id'))='boolean' then 'boolean'
    end as format, case
		when f->>'kind' in ('choice','multiple') then coalesce((
			select string_agg(opt->>'name', ', ')
			from jsonb_array_elements(f->'options') opt
			where (e.answers->(f->>'id')) ? (opt->>'id')
		), '')
		when f->>'kind'='ratings' then (select string_agg(r->>'name',', ') from jsonb_array_elements(e.answers->(f->>'id')->'rows') r)
		when f->>'kind'='links' then (select string_agg(r->>'title',', ') from jsonb_array_elements(e.answers->(f->>'id')->'entries') r)
		else e.answers->>(f->>'id')
	end as value
	from jsonb_array_elements(t.definition->'fields') f
	where f->>'kind' not in ('location','photos') and e.answers ? (f->>'id')`;

const pageSize = 40;
const entryColumns = {
	id: personalEntry.id,
	itemId: personalEntry.itemId,
	answers: personalEntry.answers,
	revision: personalEntry.revision,
	trackerId: personalEntry.trackerId,
	localDate: personalEntry.localDate,
	occurredAt: personalEntry.occurredAt,
};
const itemColumns = {
	id: personalItem.id,
	name: personalItem.name,
	revision: personalItem.revision,
	itemTypeId: personalItem.itemTypeId,
};
const entryTime = <T extends { occurredAt: Date; localDate: null | string }>({
	localDate,
	...row
}: T) => ({
	...row,
	...(localDate ? { localDate } : {}),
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
						localDate: row.localDate,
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
	const searchRecords = Effect.fnUntraced(function* (
		userId: UserId,
		ids: undefined | readonly string[],
		search: string,
	) {
		if (ids?.length === 0) {
			return [];
		}
		const scope = ids
			? sql`and id in (${sql.join(
					ids.map((id) => sql`${id}`),
					sql`, `,
				)})`
			: sql``;
		return yield* session.run((db) =>
			db.execute<(typeof TrackerMatches.Type.matches)[number]>(
				sql`
				with selected as (
					select id, item_type_id, definition from personal_tracker
					where user_id = ${userId} and definition->>'retired' = 'false' ${scope}
				), matches as (
					select t.id as "trackerId", t.definition->>'name' as "trackerName",
						i.id as "itemId", i.name as "itemName", null::text as "entryId",
						null::timestamptz as moment, '' as excerpt
					from selected t join personal_item i on i.item_type_id=t.item_type_id and i.user_id=${userId}
					where strpos(lower(i.name),lower(${search}))>0
					union all
					select t.id, t.definition->>'name', i.id, i.name, e.id, e.occurred_at,
						left(coalesce(answer.value,''),160)
					from selected t join personal_entry e on e.tracker_id=t.id and e.user_id=${userId}
					join personal_item i on i.id=e.item_id and i.user_id=e.user_id
					left join lateral (
						select value from (${displayAnswers}) answers
						where strpos(lower(value),lower(${search}))>0 limit 1
					) answer on true
					where answer.value is not null or strpos(lower(i.name),lower(${search}))>0
				)
				select "trackerId","trackerName","itemId","itemName","entryId",
					to_char(moment at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "occurredAt",excerpt
				from matches order by moment desc nulls first,"itemName","trackerId","itemId","entryId" limit 30`,
				"objects",
			),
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
			itemId ? eq(personalItem.id, itemId) : undefined,
		);
		const scope = and(
			eq(personalEntry.userId, userId),
			eq(personalEntry.trackerId, definition.id),
			query.focusEntry ? eq(personalEntry.id, query.focusEntry) : undefined,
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
		searchRecords,
		sharedAnswers,
		exportEntries,
		setDesignAccess,
	};
};
