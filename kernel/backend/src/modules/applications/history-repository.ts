import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { localDateOf } from "@ryot-io/contract/modules/analytics/calendar";
import type {
	HistoryRequest,
	HistoryRow,
	HistoryTarget,
	PersonalNotes,
} from "@ryot-io/contract/modules/applications/history";
import type { TrackerLinks } from "@ryot-io/contract/modules/applications/trackers";
import type { UserId } from "@ryot-io/contract/schema/brands";
import type { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { Effect } from "effect";

import type { DatabaseSession } from "#platform/db/session";
import { definitionEntitySchema, definitionEventSchema } from "#schema/tables/definitions";
import { entity } from "#schema/tables/entities";
import { historyNotes } from "#schema/tables/trackers";

import { displayAnswers } from "./tracker-repository";
import type { HistoryWeeks } from "./weeks";
import { groupWeeks } from "./weeks";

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
	localDate: null | string;
	occurredAt: null | string;
	eventScope: null | string;
	photoIds: null | string[];
	source: HistoryRow["source"];
	label: null | HistoryRow["label"];
	details: null | HistoryRow["details"];
};
export const occurrences = (userId: UserId, evidence = false) => sql`
select ${evidence ? sql`e.created_at as created, p.id as owner, d.history->>'role' as role,x.properties->>(d.history->>'sessionStart') as start,` : sql``} 'e:'||e.id as key,x.name as title,d.name as label,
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
(select jsonb_agg(detail) from (
select jsonb_strip_nulls(jsonb_build_object('label',d.properties_schema->'fields'->k->'label','value',e.properties->>k,
'unit',case when jsonb_typeof(e.properties->k)='number' then x.properties->>(d.history->>'unitProperty') end,
'format',case when jsonb_typeof(e.properties->k)='boolean' then 'boolean' when jsonb_typeof(e.properties->k)='number' then case when k=d.history->>'percentage' then 'percent' else 'number' end end)) as detail
from jsonb_array_elements_text(d.history->'details') t(k)
where e.properties->>k is not null and d.properties_schema->'fields'->k->'label' is not null
union all
select jsonb_build_object('label',de.properties_schema->'fields'->k->'label','value',x.properties->>k,'format','seconds')
from (select d.history->>'durationProperty' as k) duration
where jsonb_typeof(x.properties->k)='number' and de.properties_schema->'fields'->k->'label' is not null
) details) as details,null::text as "localDate",null::jsonb as "photoIds"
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
'/trackers/'||t.id||'?entry='||e.id,null,null,null,null,0,0,
(select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('label',label,'value',value,'format',format))) from (${displayAnswers}) answers), e.local_date,
(select jsonb_agg(id) from jsonb_each(e.answers) a cross join lateral jsonb_array_elements_text(a.value->'ids') ids(id) where a.value->>'kind'='photos')
from personal_entry e join personal_item x on x.user_id=e.user_id and x.id=e.item_id
join personal_tracker t on t.user_id=e.user_id and t.id=e.tracker_id where e.user_id=${userId}`;

const detached = (userId: UserId) => sql`
select 'n:'||n.target,n.title,null,'detached',false,
to_char(n.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
to_char(n.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
null,null,null,null,null,n.revision,0,
(select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('label',f->>'name','format',case when jsonb_typeof(n.answers->(f->>'id'))='boolean' then 'boolean' end,'value',case when f->>'kind' in ('choice','multiple') then coalesce((select string_agg(opt->>'name',', ') from jsonb_array_elements(f->'options') opt where (n.answers->(f->>'id')) ? (opt->>'id')),'') else n.answers->>(f->>'id') end)))
from jsonb_array_elements(n.fields) f where n.answers ? (f->>'id')),null,null
from history_notes n where n.user_id=${userId} and n.target<>'' and n.answers<>'{}'::jsonb
and not exists(select 1 from event e where e.user_id=n.user_id and (n.target='event:'||e.id or n.target='item:'||e.entity_id))`;

const toHistoryRow = (
	row: Occurrence,
	forRow?: (row: Occurrence, kind: HistoryTarget["kind"]) => null | PersonalNotes,
) =>
	({
		key: row.key,
		href: row.href,
		title: row.title,
		source: row.source,
		dateOnly: row.dateOnly,
		occurredAt: row.occurredAt,
		details: row.details ?? [],
		item: forRow?.(row, "item") ?? null,
		photoIds: row.photoIds ?? undefined,
		event: forRow?.(row, "event") ?? null,
		localDate: row.localDate ?? undefined,
		label: row.label ?? kernelMessage("client.home.history"),
		detachedRevision: row.source === "detached" ? row.eventRevision : undefined,
	}) satisfies HistoryRow;

export const historyRepository = (session: DatabaseSession["Service"]) => {
	const loadNotes = Effect.fnUntraced(function* (userId: UserId, records: readonly Occurrence[]) {
		const scopes = records.flatMap((row) =>
			[row.eventScope, row.itemScope].filter((v) => v !== null),
		);
		const targets = [
			"",
			...records.flatMap((row) => ["event:" + row.eventId, "item:" + row.itemId]),
		];
		const rows = yield* session.run((db) =>
			db
				.select()
				.from(historyNotes)
				.where(
					and(
						eq(historyNotes.userId, userId),
						inArray(historyNotes.scope, scopes),
						inArray(historyNotes.target, targets),
					),
				),
		);
		const dates = new Map<string, string>();
		if (rows.some((r) => r.target === "" && r.followUp)) {
			const results = yield* session.run((db) =>
				db.execute<{ date: string; scope: string }>(
					sql`
 select def.scope,(max(case when r."dateOnly" then left(r."occurredAt",10)::date else (r."occurredAt"::timestamptz at time zone (u.preferences->>'reportingTimeZone'))::date end)+(def.follow_up->>'days')::int)::text as date
 from history_notes def join history_notes a on a.scope=def.scope and a.user_id=def.user_id
 join "user" u on u.id=def.user_id
 join (${occurrences(userId)}) r on a.target='event:'||r."eventId" and r."eventScope"=def.scope
 where def.user_id=${userId} and def.target='' and def.follow_up is not null and r."occurredAt" is not null and r.source<>'calculated'
 and (a.answers->(def.follow_up->>'fieldId')) ? (def.follow_up->>'optionId')
 group by def.scope,def.follow_up`,
					"objects",
				),
			);
			for (const result of results) {
				dates.set(result.scope, result.date);
			}
		}
		return (row: Occurrence, kind: HistoryTarget["kind"]) => {
			const id = kind === "item" ? row.itemId : row.eventId;
			const scope = kind === "item" ? row.itemScope : row.eventScope;
			if (!id || !scope || (row.source === "calculated" && kind === "event")) {
				return null;
			}
			const key = kind + ":" + id;
			const current = rows.find((n) => n.scope === scope && n.target === "");
			return {
				target: { id, kind },
				fields: current?.fields ?? [],
				revision: current?.revision ?? 0,
				nextDate: dates.get(scope) ?? null,
				followUp: current?.followUp ?? null,
				recordRevision: kind === "item" ? row.itemRevision : row.eventRevision,
				answers: rows.find((n) => n.scope === scope && n.target === key)?.answers ?? {},
			} satisfies PersonalNotes;
		};
	});
	const notes = Effect.fnUntraced(function* (
		userId: UserId,
		row: Occurrence,
		kind: HistoryTarget["kind"],
	) {
		return (yield* loadNotes(userId, [row]))(row, kind);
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
	const captureItem = (userId: UserId, pluginId: string, slug: string, id: string) =>
		session.run((db) =>
			db
				.select({ title: entity.name })
				.from(entity)
				.where(
					and(
						eq(entity.id, id),
						eq(entity.entitySchemaPluginId, pluginId),
						eq(entity.entitySchemaSlug, slug),
						or(eq(entity.userId, userId), isNull(entity.userId)),
					),
				)
				.limit(1),
		);
	const questionTargets = (revision: string, slugs: readonly string[]) =>
		session.run((db) =>
			db
				.select({
					item: definitionEntitySchema.slug,
					event: definitionEventSchema.slug,
					itemName: definitionEntitySchema.name,
					eventName: definitionEventSchema.name,
				})
				.from(definitionEntitySchema)
				.innerJoin(
					definitionEventSchema,
					eq(definitionEventSchema.entitySchemaId, definitionEntitySchema.id),
				)
				.where(
					and(
						eq(definitionEntitySchema.pluginRevisionId, revision),
						inArray(definitionEntitySchema.slug, slugs),
					),
				)
				.orderBy(definitionEntitySchema.position, definitionEventSchema.position),
		);
	const questionDefinitions = (userId: UserId, scopes: readonly string[]) =>
		session.run((db) =>
			db
				.select()
				.from(historyNotes)
				.where(
					and(
						eq(historyNotes.userId, userId),
						eq(historyNotes.target, ""),
						inArray(historyNotes.scope, scopes),
					),
				),
		);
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
						followUp: note.followUp,
						revision: note.revision,
						occurredAt: note.occurredAt,
					},
				}),
		);
	const validLinks = Effect.fnUntraced(function* (
		userId: UserId,
		id: string,
		links: TrackerLinks["entries"],
	) {
		const rows = yield* session.run((db) =>
			db.execute<TrackerLinks["entries"][number]>(
				sql`select key,title from (${occurrences(userId)} union all ${personal(userId)}) records where ${inArray(
					sql`key`,
					links.map((l) => l.key),
				)}`,
				"objects",
			),
		);
		return links.every(
			(link) =>
				link.key !== "t:" + id &&
				rows.some((row) => row.key === link.key && row.title === link.title),
		);
	});
	const journalMoments = Effect.fnUntraced(function* (
		userId: UserId,
		names: ReadonlyMap<string, HistoryRow["label"]>,
		ids: readonly string[],
		zone: TimeZone,
	) {
		const scopes = [...names.keys()].filter((key) => !key.startsWith("t:"));
		const seen = new Set<string>();
		const read = Effect.fnUntraced(function* (before: ReturnType<typeof sql>, limit: number) {
			const window = sql`and e.occurred_at<=${before} order by e.occurred_at desc,e.id desc limit 32`;
			const rows = yield* session.run((db) =>
				db.execute<Occurrence & { image: HistoryRow["image"] }>(
					sql`
with sources as (
select p.id,d.slug,array_agg(de.slug) as types
from plugin p join definition_entity_schema de on de.plugin_revision_id=p.active_revision_id
join definition_event_schema d on d.entity_schema_id=de.id
where d.history is not null and (d.history->>'component') is distinct from 'true' and ${inArray(sql`p.package_id||':'||de.slug`, scopes)}
group by p.id,d.slug
), candidates as materialized (
select recent.id from sources s cross join lateral (
select e.id from event e where e.user_id=${userId} and e.event_schema_plugin_id=s.id and e.event_schema_slug=s.slug
and e.occurred_at<=${before} and exists(select 1 from entity x where x.id=e.entity_id and x.entity_schema_slug=any(s.types))
order by e.occurred_at desc,e.created_at desc,e.id collate "C" desc limit 12) recent)
select records.*,(select jsonb_build_object('type','remote','url',a.asset->>'url')
from entity_provider_asset a where a.entity_id=records."itemId" and a.published and a.asset->>'url' is not null
order by a.is_primary desc,a.position limit 1) as image
from ((${occurrences(userId)} and e.id in (select id from candidates))
union all (${personal(userId)} and ${inArray(sql`t.id`, ids)} ${window})) records
where href is not null and "occurredAt" is not null order by "sortTime" desc,key desc`,
					"objects",
				),
			);
			const moments: HistoryRow[] = [];
			const counts = new Map<string, number>();
			const overflow: HistoryRow[] = [];
			for (const row of rows) {
				const key = row.itemId ?? row.key;
				if (seen.has(key)) {
					continue;
				}
				seen.add(key);
				let localDate = row.localDate ?? undefined;
				if (!localDate && row.occurredAt) {
					localDate = row.dateOnly
						? row.occurredAt.slice(0, 10)
						: localDateOf(row.occurredAt, zone);
				}
				const moment = { ...toHistoryRow(row), localDate, image: row.image };
				if (row.itemScope) {
					const count = counts.get(row.itemScope) ?? 0;
					if (count >= 2) {
						overflow.push(moment);
						continue;
					}
					counts.set(row.itemScope, count + 1);
				}
				moments.push(moment);
				if (moments.length === limit) {
					break;
				}
			}
			return moments.concat(overflow.slice(0, limit - moments.length));
		});
		const groups = yield* session.run((db) =>
			db.execute<{ date: string; count: number; scope: null | string }>(
				sql`
 with dates as (select (now() at time zone ${zone})::date-i as day from generate_series(0,6) i),
 moments as (
 select case when e.properties->>(d.history->>'calendarDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then (e.properties->>(d.history->>'calendarDate'))::date else (e.occurred_at at time zone ${zone})::date end as day,p.package_id||':'||de.slug as scope
 from event e join entity x on x.id=e.entity_id join plugin p on p.id=e.event_schema_plugin_id
 join plugin_installation i on i.plugin_id=p.id and i.user_id=e.user_id
 join definition_entity_schema de on de.plugin_revision_id=p.active_revision_id and de.slug=x.entity_schema_slug
 join definition_event_schema d on d.entity_schema_id=de.id and d.slug=e.event_schema_slug
 where p.status='active' and i.is_hidden=false and i.health_reason is null and i.uninstalled_at is null
 and (e.properties->>(d.history->>'unknownDate')) is distinct from 'true'
 and e.user_id=${userId} and e.occurred_at>=now()-interval '8 days' and e.occurred_at<=now()
 and (x.user_id is null or x.user_id=${userId}) and d.history is not null and (d.history->>'component') is distinct from 'true'
 and ${inArray(sql`p.package_id||':'||de.slug`, scopes)}
 union all select coalesce(local_date::date,(occurred_at at time zone ${zone})::date), 't:'||e.tracker_id from personal_entry e
 where e.user_id=${userId} and occurred_at<=now() and ${inArray(sql`e.tracker_id`, ids)}
 )
 select to_char(d.day,'YYYY-MM-DD') as date,m.scope,count(m.day)::int as count from dates d left join moments m on m.day=d.day group by d.day,m.scope order by d.day,m.scope`,
				"objects",
			),
		);
		const days = new Map<string, { date: string; count: number }>();
		const totals = new Map<string, { count: number; label: HistoryRow["label"] }>();
		for (const { date, scope, count } of groups) {
			const label = scope ? names.get(scope) : undefined;
			days.set(date, { date, count: (days.get(date)?.count ?? 0) + count });
			if (label && count) {
				const key = stableStringify(label);
				totals.set(key, { label, count: (totals.get(key)?.count ?? 0) + count });
			}
		}
		return {
			...(totals.size
				? {
						days: [...days.values()],
						totals: [...totals.values()].sort((a, b) => b.count - a.count),
					}
				: {}),
			recent: yield* read(sql`now()`, 6),
			memories: yield* read(sql`now()-interval '1 year'`, 3),
		};
	});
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
		const forRow = yield* loadNotes(userId, rows);
		const entries = rows.slice(0, 30).map((row) => toHistoryRow(row, forRow));
		const last = rows[29];
		return { entries, nextCursor: rows.length > 30 && last ? last.sortTime + last.key : null };
	});
	const weeks = Effect.fnUntraced(function* (
		user: CurrentUserValue,
		input: typeof HistoryWeeks.Type,
		owners: readonly string[],
	) {
		const rows = yield* session.run((db) =>
			db.execute<Occurrence & { role: string; start: null | string }>(
				sql`
select * from (${occurrences(user.id, true)}) r where href is not null and ${inArray(sql`owner`, owners)} and
((role='completion' and "itemScope"=${input.completion}) or (role='session' and "itemScope"=${input.session}))
order by "sortTime" desc,key desc limit 10001`,
				"objects",
			),
		);
		return groupWeeks(rows, user.preferences, input.count);
	});
	const eraseNote = (userId: UserId, key: string, revision: number) =>
		session.run((db) =>
			db
				.delete(historyNotes)
				.where(
					and(
						eq(historyNotes.userId, userId),
						eq(historyNotes.revision, revision),
						sql`${historyNotes.target}<>'' and 'n:'||${historyNotes.target}=${key} and not exists(select 1 from event e where e.user_id=${userId} and (${historyNotes.target}='event:'||e.id or ${historyNotes.target}='item:'||e.entity_id))`,
					),
				)
				.returning({ target: historyNotes.target }),
		);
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
						sql`${historyNotes.target} in ('',${source},${target})`,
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
			const current = rows.find((r) => r.target === "" && r.scope === row.scope);
			if (!current) {
				return false;
			}
			yield* saveNote({
				...(other ?? row),
				target,
				fields: current.fields,
				revision: current.revision + 1,
				answers: { ...row.answers, ...other?.answers },
			});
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
	return {
		weeks,
		notes,
		history,
		saveNote,
		eraseNote,
		targetRow,
		validLinks,
		mergeNotes,
		exportNotes,
		captureItem,
		journalMoments,
		questionTargets,
		questionDefinitions,
	};
};
