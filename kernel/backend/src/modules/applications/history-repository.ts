import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { localDateOf } from "@ryot-io/contract/modules/analytics/calendar";
import type { HistoryRequest, HistoryRow } from "@ryot-io/contract/modules/applications/history";
import type { TrackerLinks } from "@ryot-io/contract/modules/applications/trackers";
import type { UserId } from "@ryot-io/contract/schema/brands";
import type { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { inArray, sql } from "drizzle-orm";
import { Effect } from "effect";

import type { DatabaseSession } from "#platform/db/session";

import { displayAnswers } from "./tracker-repository";
import type { HistoryWeeks } from "./weeks";
import { groupWeeks } from "./weeks";

type Occurrence = {
	key: string;
	title: string;
	sortTime: string;
	dateOnly: boolean;
	href: null | string;
	itemId: null | string;
	itemScope: null | string;
	localDate: null | string;
	occurredAt: null | string;
	photoIds: null | string[];
	source: HistoryRow["source"];
	label: null | HistoryRow["label"];
	details: null | HistoryRow["details"];
};
const occurrences = (userId: UserId, evidence = false) => sql`
select ${evidence ? sql`e.created_at as created, p.id as owner, d.history->>'role' as role,x.properties->>(d.history->>'sessionStart') as start,` : sql``} 'e:'||e.id as key,x.name as title,d.name as label,
case when e.properties ? (d.history->>'calculatedBy') then 'calculated'
when e.properties ? (d.history->>'importedBy') then 'imported' else 'recorded' end as source,
coalesce(e.properties ? (d.history->>'calendarDate'),false) as "dateOnly",
case when e.properties->>(d.history->>'unknownDate')='true' then null
when e.properties->>(d.history->>'calendarDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then (e.properties->>(d.history->>'calendarDate'))||'T00:00:00.000Z'
else to_char(e.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end as "occurredAt",
to_char(e.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "sortTime",
case when p.id is null or (p.status='active' and i.is_hidden=false and i.health_reason is null and i.uninstalled_at is null) then '/e/'||x.id end as href,
x.id as "itemId",coalesce(p.package_id,'')||':'||x.entity_schema_slug as "itemScope",
(select jsonb_agg(detail) from (
select jsonb_strip_nulls(jsonb_build_object('label',label,'value',value#>>'{}',
'unit',case when jsonb_typeof(value)='number' then x.properties->>(d.history->>'unitProperty') end,
'format',case when jsonb_typeof(value)='boolean' then 'boolean' when jsonb_typeof(value)='number' then case when k=d.history->>'percentage' then 'percent' else 'number' end end)) as detail
from jsonb_array_elements(d.history->'details') t(declared)
cross join lateral (select coalesce(declared->>'field',declared#>>'{}') as k) detail_key
cross join lateral (select e.properties->k as recorded,d.properties_schema->'fields'->k as field) detail_source
cross join lateral (select case when jsonb_typeof(declared)='string' then recorded else recorded->(declared->>'value') end as value,
case when jsonb_typeof(declared)='string' then field->'label' else (
select choice->'label' from jsonb_array_elements(field->'properties'->(declared->>'labelledBy')->'choices'->'values') choice
where choice->>'value'=recorded->>(declared->>'labelledBy')) end as label) detail_field
where value#>>'{}' is not null and label is not null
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
'/trackers/'||t.id||'?entry='||e.id,null,null,
(select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('label',label,'value',value,'format',format))) from (${displayAnswers}) answers), e.local_date,
(select jsonb_agg(id) from jsonb_each(e.answers) a cross join lateral jsonb_array_elements_text(a.value->'ids') ids(id) where a.value->>'kind'='photos')
from personal_entry e join personal_item x on x.user_id=e.user_id and x.id=e.item_id
join personal_tracker t on t.user_id=e.user_id and t.id=e.tracker_id where e.user_id=${userId}`;

const toHistoryRow = (row: Occurrence) =>
	({
		key: row.key,
		href: row.href,
		title: row.title,
		source: row.source,
		dateOnly: row.dateOnly,
		occurredAt: row.occurredAt,
		details: row.details ?? [],
		photoIds: row.photoIds ?? undefined,
		localDate: row.localDate ?? undefined,
		label: row.label ?? kernelMessage("client.home.history"),
	}) satisfies HistoryRow;

export const historyRepository = (session: DatabaseSession["Service"]) => {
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
		/** What the totals call each scope; a scope left out goes by its schema's `totalName` or name. */
		names: ReadonlyMap<string, HistoryRow["label"]>,
		trackerIds: readonly string[],
		zone: TimeZone,
	) {
		const limit = 6;
		const window = sql`and e.occurred_at<=now() order by e.occurred_at desc,e.id desc limit 32`;
		const seen = new Set<string>();
		const rows = yield* session.run((db) =>
			db.execute<Occurrence>(
				sql`
with sources as (
select p.id,d.slug,array_agg(de.slug) as types
from plugin p join plugin_installation i on i.plugin_id=p.id and i.user_id=${userId}
join definition_entity_schema de on de.plugin_revision_id=p.active_revision_id
join definition_event_schema d on d.entity_schema_id=de.id
where d.history is not null and (d.history->>'component') is distinct from 'true'
group by p.id,d.slug
), candidates as materialized (
select recent.id from sources s cross join lateral (
select e.id from event e where e.user_id=${userId} and e.event_schema_plugin_id=s.id and e.event_schema_slug=s.slug
and e.occurred_at<=now() and exists(select 1 from entity x where x.id=e.entity_id and x.entity_schema_slug=any(s.types))
order by e.occurred_at desc,e.created_at desc,e.id collate "C" desc limit 12) recent)
select records.* from ((${occurrences(userId)} and e.id in (select id from candidates))
union all (${personal(userId)} and ${inArray(sql`t.id`, trackerIds)} ${window})) records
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
				localDate = row.dateOnly ? row.occurredAt.slice(0, 10) : localDateOf(row.occurredAt, zone);
			}
			const moment = { ...toHistoryRow(row), localDate };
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
		const recent = moments.concat(overflow.slice(0, limit - moments.length));
		const groups = yield* session.run((db) =>
			db.execute<{
				date: string;
				count: number;
				scope: null | string;
				name: null | HistoryRow["label"];
			}>(
				sql`
 with dates as (select (now() at time zone ${zone})::date-i as day from generate_series(0,6) i),
 moments as (
 select case when e.properties->>(d.history->>'calendarDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then (e.properties->>(d.history->>'calendarDate'))::date else (e.occurred_at at time zone ${zone})::date end as day,p.package_id||':'||de.slug as scope,de.name||coalesce(d.history->'totalName','{}'::jsonb) as name
 from event e join entity x on x.id=e.entity_id join plugin p on p.id=e.event_schema_plugin_id
 join plugin_installation i on i.plugin_id=p.id and i.user_id=e.user_id
 join definition_entity_schema de on de.plugin_revision_id=p.active_revision_id and de.slug=x.entity_schema_slug
 join definition_event_schema d on d.entity_schema_id=de.id and d.slug=e.event_schema_slug
 where p.status='active' and i.is_hidden=false and i.health_reason is null and i.uninstalled_at is null
 and (e.properties->>(d.history->>'unknownDate')) is distinct from 'true'
 and e.user_id=${userId} and e.occurred_at>=now()-interval '8 days' and e.occurred_at<=now()
 and (x.user_id is null or x.user_id=${userId}) and d.history is not null and (d.history->>'component') is distinct from 'true'
 union all select coalesce(local_date::date,(occurred_at at time zone ${zone})::date), 't:'||e.tracker_id,null::jsonb from personal_entry e
 where e.user_id=${userId} and occurred_at<=now() and ${inArray(sql`e.tracker_id`, trackerIds)}
 )
 select to_char(d.day,'YYYY-MM-DD') as date,m.scope,m.name,count(m.day)::int as count from dates d left join moments m on m.day=d.day group by d.day,m.scope,m.name order by d.day,m.scope`,
				"objects",
			),
		);
		const days = new Map<string, { date: string; count: number }>();
		const totals = new Map<string, { count: number; label: HistoryRow["label"] }>();
		for (const { date, name, scope, count } of groups) {
			const label = scope ? (names.get(scope) ?? name) : undefined;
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
			recent,
		};
	});
	const history = Effect.fnUntraced(function* (userId: UserId, query: typeof HistoryRequest.Type) {
		const rows = yield* session.run((db) =>
			db.execute<Occurrence>(
				sql`
select * from (${occurrences(userId)} union all ${personal(userId)}) records
where true
${query.key ? sql`and key=${query.key}` : sql``}
${query.cursor ? sql`and ("sortTime"||key) collate "C"<${query.cursor}` : sql``}
${query.search ? sql`and strpos(lower(title),lower(${query.search}))>0` : sql``}
order by ("sortTime"||key) collate "C" desc limit 31`,
				"objects",
			),
		);
		const entries = rows.slice(0, 30).map(toHistoryRow);
		const last = rows[29];
		return { entries, nextCursor: rows.length > 30 && last ? last.sortTime + last.key : null };
	});
	const weeks = Effect.fnUntraced(function* (
		user: CurrentUserValue,
		input: typeof HistoryWeeks.Type,
		owners: readonly string[],
	) {
		const rows = yield* session.run((db) =>
			db.execute<Occurrence & { href: string; role: string; start: null | string }>(
				sql`
select * from (${occurrences(user.id, true)}) r where href is not null and ${inArray(sql`owner`, owners)} and
((role='completion' and "itemScope"=${input.completion}) or (role='session' and "itemScope"=${input.session}))
order by "sortTime" desc,key desc limit 10001`,
				"objects",
			),
		);
		return groupWeeks(rows, user.preferences, input.count);
	});
	return { weeks, history, validLinks, journalMoments };
};
