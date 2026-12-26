import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { localDateOf } from "@ryot-io/contract/modules/analytics/calendar";
import type { HistoryRequest, HistoryRow } from "@ryot-io/contract/modules/applications/history";
import type { TrackerLinks } from "@ryot-io/contract/modules/applications/trackers";
import type { EventHistory } from "@ryot-io/contract/modules/plugins/manifest";
import type { UserId } from "@ryot-io/contract/schema/brands";
import type { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { type Message, stampNamespace } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { inArray, sql } from "drizzle-orm";
import { Effect } from "effect";

import type { DatabaseSession } from "#platform/db/session";

import { type HistoryFacts, historySentence, partOfKey, partOfPaths } from "./history-sentences";
import { displayAnswers } from "./tracker-repository";
import type { HistoryWeeks } from "./weeks";
import { groupWeeks } from "./weeks";

export type RecentMoment = {
	readonly icon: string;
	readonly row: HistoryRow;
	readonly heading?: Message;
	readonly itemIds: readonly (null | string)[];
};

type Moment = {
	together?: Message;
	readonly icon: string;
	readonly row: HistoryRow;
	readonly itemScope: null | string;
	readonly itemIds: (null | string)[];
};

type Occurrence = {
	key: string;
	icon: string;
	title: string;
	sortTime: string;
	dateOnly: boolean;
	href: null | string;
	itemId: null | string;
	ownerId: null | string;
	itemScope: null | string;
	localDate: null | string;
	occurredAt: null | string;
	photoIds: null | string[];
	source: HistoryRow["source"];
	label: null | HistoryRow["label"];
	details: null | HistoryRow["details"];
	recorded: null | HistoryFacts["event"];
	described: null | HistoryFacts["entity"];
	together: null | NonNullable<EventHistory["together"]>;
	sentences: null | NonNullable<EventHistory["sentences"]>;
};

const recentMoment = (
	{ row, icon, itemIds, together, itemScope }: Moment,
	itemsOn: ReadonlyMap<string, number>,
): RecentMoment => {
	if (together === undefined) {
		return { row, icon, itemIds };
	}
	const count = Math.max(itemsOn.get(`${row.localDate}|${itemScope}`) ?? 0, itemIds.length);
	return { row, icon, itemIds, heading: { ...together, params: { count } } };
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
d.history->'sentences' as sentences,d.history->'together' as together,p.id as "ownerId",coalesce(de.icon,'') as icon,e.properties as recorded,
(select jsonb_object_agg(k#>>'{}',x.properties->(k#>>'{}')) from jsonb_path_query(d.history,'$.sentences[*].params.*.entity') k) as described,
null::jsonb as details,null::text as "localDate",null::jsonb as "photoIds"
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
'/trackers/'||t.id||'?entry='||e.id,null,'t:'||t.id,null,null,null,'list',null,null,
(select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('label',label,'value',value,'format',format))) from (${displayAnswers}) answers), e.local_date,
(select jsonb_agg(id) from jsonb_each(e.answers) a cross join lateral jsonb_array_elements_text(a.value->'ids') ids(id) where a.value->>'kind'='photos')
from personal_entry e join personal_item x on x.user_id=e.user_id and x.id=e.item_id
join personal_tracker t on t.user_id=e.user_id and t.id=e.tracker_id where e.user_id=${userId}`;

type PartOfNames = ReadonlyMap<string, HistoryFacts["partOf"]>;

const recordSentence = (row: Occurrence, partOf: PartOfNames) =>
	row.ownerId === null || row.sentences === null
		? undefined
		: historySentence(row.ownerId, row.sentences, {
				event: row.recorded ?? {},
				entity: row.described ?? {},
				partOf: partOf.get(row.key) ?? new Map(),
			});

const toHistoryRow = (row: Occurrence, partOf: PartOfNames) =>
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
		label: recordSentence(row, partOf) ?? row.label ?? kernelMessage("client.home.history"),
	}) satisfies HistoryRow;

export const historyRepository = (session: DatabaseSession["Service"]) => {
	/** What the items of these rows are part of, for the sentences that name it. */
	const partOfNames = Effect.fnUntraced(function* (userId: UserId, rows: readonly Occurrence[]) {
		const wanted = rows.flatMap(({ key, itemId, ownerId, sentences }) =>
			itemId === null || ownerId === null || sentences === null
				? []
				: partOfPaths(sentences).map((path) => ({ key, path, itemId, ownerId })),
		);
		const names = new Map<string, Map<string, string>>();
		if (wanted.length === 0) {
			return names;
		}
		const found = yield* session.run((db) =>
			db.execute<{ key: string; name: string; path: string[] }>(
				sql`
with recursive steps as (
select w.key,w.path,w."ownerId",w."itemId" as at,0 as depth
from jsonb_to_recordset(${stableStringify(wanted)}::jsonb) as w(key text,path jsonb,"ownerId" text,"itemId" text)
union all
select s.key,s.path,s."ownerId",r.source_entity_id,s.depth+1 from steps s
join relationship r on r.target_entity_id=s.at and r.relationship_schema_plugin_id=s."ownerId"
and r.relationship_schema_slug=s.path->>s.depth and (r.user_id is null or r.user_id=${userId})
)
select s.key,s.path,min(x.name) as name from steps s join entity x on x.id=s.at
where s.depth=jsonb_array_length(s.path) and (x.user_id is null or x.user_id=${userId})
group by s.key,s.path`,
				"objects",
			),
		);
		for (const { key, name, path } of found) {
			names.set(key, (names.get(key) ?? new Map<string, string>()).set(partOfKey(path), name));
		}
		return names;
	});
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
group by p.id,d.slug,d.history ? 'together'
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
		const partOf = yield* partOfNames(userId, rows);
		const moments: Moment[] = [];
		const counts = new Map<string, number>();
		const overflow: Moment[] = [];
		const together = new Map<string, Moment>();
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
			const moment: Moment = {
				icon: row.icon,
				itemIds: [row.itemId],
				itemScope: row.itemScope,
				row: { ...toHistoryRow(row, partOf), localDate },
			};
			if (row.together !== null && row.ownerId !== null) {
				const day = `${localDate}|${row.itemScope}`;
				const first = together.get(day);
				if (first !== undefined) {
					first.itemIds.push(row.itemId);
					first.together ??= stampNamespace(row.ownerId, row.together.text);
					continue;
				}
				together.set(day, moment);
			} else if (row.itemScope && row.itemId !== null) {
				const count = counts.get(row.itemScope) ?? 0;
				if (count >= 2) {
					overflow.push(moment);
					continue;
				}
				counts.set(row.itemScope, count + 1);
			}
			if (moments.length < limit) {
				moments.push(moment);
			}
		}
		const recent = moments.concat(overflow.slice(0, limit - moments.length));
		const groups = yield* session.run((db) =>
			db.execute<{
				count: number;
				/** Null for what the whole week holds, where an item counts once however many days it is on. */
				date: null | string;
				scope: null | string;
				name: null | HistoryRow["label"];
			}>(
				sql`
 with dates as (select (now() at time zone ${zone})::date-i as day from generate_series(0,6) i),
 moments as (
 select case when e.properties->>(d.history->>'calendarDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then (e.properties->>(d.history->>'calendarDate'))::date else (e.occurred_at at time zone ${zone})::date end as day,p.package_id||':'||de.slug as scope,de.name||coalesce(d.history->'totalName','{}'::jsonb) as name,case when d.history->>'countedBy'='session' then coalesce(e.session_entity_id,e.entity_id) else e.entity_id end as item
 from event e join entity x on x.id=e.entity_id join plugin p on p.id=e.event_schema_plugin_id
 join plugin_installation i on i.plugin_id=p.id and i.user_id=e.user_id
 join definition_entity_schema de on de.plugin_revision_id=p.active_revision_id and de.slug=x.entity_schema_slug
 join definition_event_schema d on d.entity_schema_id=de.id and d.slug=e.event_schema_slug
 where p.status='active' and i.is_hidden=false and i.health_reason is null and i.uninstalled_at is null
 and (e.properties->>(d.history->>'unknownDate')) is distinct from 'true'
 and e.user_id=${userId} and e.occurred_at>=now()-interval '8 days' and e.occurred_at<=now()
 and (x.user_id is null or x.user_id=${userId}) and d.history is not null and (d.history->>'component') is distinct from 'true'
 union all select coalesce(local_date::date,(occurred_at at time zone ${zone})::date), 't:'||e.tracker_id,null::jsonb,e.id from personal_entry e
 where e.user_id=${userId} and occurred_at<=now() and ${inArray(sql`e.tracker_id`, trackerIds)}
 )
 select to_char(d.day,'YYYY-MM-DD') as date,m.scope,m.name,count(distinct m.item)::int as count from dates d left join moments m on m.day=d.day group by grouping sets ((d.day,m.scope,m.name),(m.scope,m.name)) order by d.day,m.scope`,
				"objects",
			),
		);
		const days = new Map<string, { date: string; count: number }>();
		const totals = new Map<string, { count: number; label: HistoryRow["label"] }>();
		const itemsOn = new Map<string, number>();
		for (const { date, name, scope, count } of groups) {
			if (date !== null) {
				itemsOn.set(`${date}|${scope}`, count);
				days.set(date, { date, count: (days.get(date)?.count ?? 0) + count });
				continue;
			}
			const label = scope ? (names.get(scope) ?? name) : undefined;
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
			recent: recent.map((moment) => recentMoment(moment, itemsOn)),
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
		const shown = rows.slice(0, 30);
		const partOf = yield* partOfNames(userId, shown);
		const entries = shown.map((row) => toHistoryRow(row, partOf));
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
