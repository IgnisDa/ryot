import type {
	HistoryRequest,
	HistoryRow,
	HistoryTarget,
	PersonalNotes,
} from "@ryot-io/contract/modules/applications/history";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { and, eq, sql } from "drizzle-orm";
import { Effect } from "effect";

import type { DatabaseSession } from "#platform/db/session";
import { historyNotes } from "#schema/tables/trackers";

type Note = typeof historyNotes.$inferSelect;
type Occurrence = {
	key: string;
	title: string;
	sortTime: string;
	dateOnly: boolean;
	href: null | string;
	itemRevision: number;
	itemId: null | string;
	eventRevision: number;
	eventId: null | string;
	itemScope: null | string;
	occurredAt: null | string;
	eventScope: null | string;
	source: HistoryRow["source"];
	label: null | HistoryRow["label"];
	details: null | HistoryRow["details"];
};
const occurrences = (userId: UserId) => sql`
select 'e:'||e.id as key,x.name as title,d.name as label,
case when e.properties ? (d.history->>'calculatedBy') then 'calculated'
when e.properties ? (d.history->>'importedBy') then 'imported' else 'recorded' end as source,
coalesce(e.properties ? (d.history->>'calendarDate'),false) as "dateOnly",
case when e.properties->>(d.history->>'unknownDate')='true' then null
when e.properties->>(d.history->>'calendarDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then (e.properties->>(d.history->>'calendarDate'))||'T00:00:00.000Z'
else to_char(e.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end as "occurredAt",
to_char(e.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "sortTime",
case when p.id is null or (p.status='active' and i.is_hidden=false and i.health_reason is null and i.uninstalled_at is null) then '/e/'||x.id end as href,
x.id as "itemId", e.id as "eventId",coalesce(p.package_id,'')||':'||x.entity_schema_slug as "itemScope",
coalesce(p.package_id,'')||':'||x.entity_schema_slug||':'||e.event_schema_slug as "eventScope",
e.revision as "eventRevision",x.content_generation as "itemRevision",
(select jsonb_agg(jsonb_build_object('label',d.properties_schema->'fields'->k->'label','value',e.properties->>k))
from jsonb_array_elements_text(d.history->'details') t(k)
where e.properties->>k is not null and d.properties_schema->'fields'->k->'label' is not null) as details
from event e inner join entity x on e.entity_id=x.id
left join plugin p on p.id=e.event_schema_plugin_id
left join plugin_installation i on i.plugin_id=p.id and i.user_id=e.user_id
left join definition_entity_schema de on de.plugin_revision_id is not distinct from p.active_revision_id and de.slug=x.entity_schema_slug
left join definition_event_schema d on d.entity_schema_id=de.id and d.slug=e.event_schema_slug
where e.user_id=${userId} and (x.user_id is null or x.user_id=${userId})`;

const personal = (userId: UserId) => sql`
select 't:'||e.id,x.name,to_jsonb(t.definition->>'entryName'),'personal',false,
to_char(e.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
to_char(e.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
'/trackers/'||t.id,null,null,null,null,0,0,
(select jsonb_agg(jsonb_build_object('label',f->>'name','value',e.answers->>(f->>'id')))
from jsonb_array_elements(t.definition->'fields') f where e.answers ? (f->>'id'))
from personal_entry e join personal_item x on x.user_id=e.user_id and x.id=e.item_id
join personal_tracker t on t.user_id=e.user_id and t.id=e.tracker_id where e.user_id=${userId}`;

const detached = (userId: UserId) => sql`
select 'n:'||n.target,n.title,null,'detached',false,
to_char(n.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
to_char(n.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
null,null,null,null,null,0,0,
(select jsonb_agg(jsonb_build_object('label',f->>'name','value',n.answers->>(f->>'id')))
from jsonb_array_elements(n.fields) f where n.answers ? (f->>'id'))
from history_notes n where n.user_id=${userId} and n.target<>'' and n.answers<>'{}'::jsonb
and not exists(select 1 from event e where e.user_id=n.user_id and (n.target='event:'||e.id or n.target='item:'||e.entity_id))`;

export const historyRepository = (session: DatabaseSession["Service"]) => {
	const notes = Effect.fnUntraced(function* (
		userId: UserId,
		row: Occurrence,
		kind: HistoryTarget["kind"],
	) {
		const id = kind === "item" ? row.itemId : row.eventId;
		const scope = kind === "item" ? row.itemScope : row.eventScope;
		if (!id || !scope || (row.source === "calculated" && kind === "event")) {
			return null;
		}
		const key = kind + ":" + id;
		const rows = yield* session.run((db) =>
			db
				.select()
				.from(historyNotes)
				.where(
					and(
						eq(historyNotes.userId, userId),
						eq(historyNotes.scope, scope),
						sql`${historyNotes.target} in ('',${key})`,
					),
				),
		);
		const current = rows.find((n) => n.target === "");
		return {
			target: { id, kind },
			fields: current?.fields ?? [],
			revision: current?.revision ?? 0,
			answers: rows.find((n) => n.target === key)?.answers ?? {},
			recordRevision: kind === "item" ? row.itemRevision : row.eventRevision,
		} satisfies PersonalNotes;
	});
	const targetRow = Effect.fnUntraced(function* (userId: UserId, target: HistoryTarget) {
		const [row] = yield* session.run((db) =>
			db.execute<Occurrence>(
				sql`select * from (${occurrences(userId)}) records where ${target.kind === "item" ? sql`"itemId"` : sql`"eventId"`}=${target.id} order by "sortTime" desc,key desc limit 1`,
				"objects",
			),
		);
		return row;
	});
	const saveNote = (note: Note) =>
		session.run((db) =>
			db
				.insert(historyNotes)
				.values(note)
				.onConflictDoUpdate({
					target: [historyNotes.userId, historyNotes.scope, historyNotes.target],
					set: {
						title: note.title,
						fields: note.fields,
						answers: note.answers,
						revision: note.revision,
						occurredAt: note.occurredAt,
					},
				}),
		);
	const history = Effect.fnUntraced(function* (userId: UserId, query: typeof HistoryRequest.Type) {
		const rows = yield* session.run((db) =>
			db.execute<Occurrence>(
				sql`
select * from (${occurrences(userId)} union all ${personal(userId)} union all ${detached(userId)}) records
where true
${query.key ? sql`and key=${query.key}` : sql``}
${query.source ? sql`and source=${query.source}` : sql``}
${query.cursor ? sql`and ("sortTime"||key) collate "C"<${query.cursor}` : sql``}
${
	query.search
		? sql`and (strpos(lower(title),lower(${query.search}))>0 or exists(
select 1 from history_notes a join history_notes def on def.user_id=a.user_id and def.scope=a.scope and def.target=''
cross join lateral jsonb_array_elements(def.fields) f
where a.user_id=${userId} and a.target in ('event:'||"eventId",'item:'||"itemId")
and (strpos(lower(a.answers->>(f->>'id')),lower(${query.search}))>0 or exists(
select 1 from jsonb_array_elements(f->'options') opt where strpos(lower(opt->>'name'),lower(${query.search}))>0 and (a.answers->(f->>'id')) ? (opt->>'id')))))`
		: sql``
}
order by ("sortTime"||key) collate "C" desc limit 31`,
				"objects",
			),
		);
		const entries = yield* Effect.forEach(rows.slice(0, 30), (row) =>
			Effect.gen(function* () {
				return {
					key: row.key,
					href: row.href,
					title: row.title,
					source: row.source,
					dateOnly: row.dateOnly,
					occurredAt: row.occurredAt,
					details: row.details ?? [],
					item: yield* notes(userId, row, "item"),
					event: yield* notes(userId, row, "event"),
					label: row.label ?? kernelMessage("client.home.history"),
				} satisfies HistoryRow;
			}),
		);
		const last = rows[29];
		return { entries, nextCursor: rows.length > 30 && last ? last.sortTime + last.key : null };
	});
	const exportNotes = (userId: UserId, after: string) =>
		session.run((db) =>
			db
				.select()
				.from(historyNotes)
				.where(
					and(
						eq(historyNotes.userId, userId),
						sql`(${historyNotes.scope}||'|'||${historyNotes.target}) collate "C" > ${after}`,
					),
				)
				.orderBy(sql`(${historyNotes.scope}||'|'||${historyNotes.target}) collate "C"`)
				.limit(64),
		);
	const mergeNotes = Effect.fnUntraced(function* (userId: UserId, from: string, into: string) {
		const source = "item:" + from;
		const target = "item:" + into;
		const rows = yield* session.run((db) =>
			db
				.select()
				.from(historyNotes)
				.where(
					and(
						eq(historyNotes.userId, userId),
						sql`${historyNotes.target} in (${source},${target})`,
					),
				),
		);
		for (const row of rows.filter((r) => r.target === source)) {
			const other = rows.find((r) => r.target === target && r.scope === row.scope);
			if (
				other &&
				Object.entries(row.answers).some(
					([key, value]) =>
						Object.hasOwn(other.answers, key) &&
						stableStringify(value) !== stableStringify(other.answers[key]),
				)
			) {
				return false;
			}
			yield* saveNote({ ...row, target, answers: { ...row.answers, ...other?.answers } });
			yield* session.run((db) =>
				db
					.delete(historyNotes)
					.where(
						and(
							eq(historyNotes.userId, userId),
							eq(historyNotes.scope, row.scope),
							eq(historyNotes.target, source),
						),
					),
			);
			yield* session.run((db) =>
				db
					.update(historyNotes)
					.set({ revision: sql`${historyNotes.revision}+1` })
					.where(
						and(
							eq(historyNotes.userId, userId),
							eq(historyNotes.scope, row.scope),
							eq(historyNotes.target, ""),
						),
					),
			);
		}
		return true;
	});
	return { notes, history, saveNote, targetRow, mergeNotes, exportNotes };
};
