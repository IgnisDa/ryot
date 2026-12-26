import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { localDateOf } from "@ryot-io/contract/modules/analytics/calendar";
import type { HistoryRequest, HistoryRow } from "@ryot-io/contract/modules/applications/history";
import type { TrackerLinks } from "@ryot-io/contract/modules/applications/trackers";
import type { EventHistory } from "@ryot-io/contract/modules/plugins/manifest/event-history";
import type { UserId } from "@ryot-io/contract/schema/brands";
import type { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { type Message, stampNamespace } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { inArray, type SQL, sql } from "drizzle-orm";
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

type PartOfPath = {
	readonly key: string;
	readonly itemId: string;
	readonly ownerId: string;
	readonly path: readonly string[];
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

const instantText = (at: SQL) =>
	sql`to_char(${at} at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const calendarDate = sql`e.properties->>(d.history->>'calendarDate')`;

const isCalendarDate = sql`${calendarDate} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`;

const unknownDate = sql`e.properties->>(d.history->>'unknownDate')`;

const pluginIsAvailable = sql`p.status='active' and i.is_hidden=false and i.health_reason is null and i.uninstalled_at is null`;

const eventSource = sql`case
	when e.properties ? (d.history->>'calculatedBy') then 'calculated'
	when e.properties ? (d.history->>'importedBy') then 'imported'
	else 'recorded'
end`;

const eventOccurredAt = sql`case
	when ${unknownDate}='true' then null
	when ${isCalendarDate} then (${calendarDate})||'T00:00:00.000Z'
	else ${instantText(sql`e.occurred_at`)}
end`;

/** The item properties its sentences name, whole where a dotted path leads into one. */
const describedProperties = sql`(
	select jsonb_object_agg(property,x.properties->property)
	from jsonb_path_query(d.history,'$.sentences[*].params.*.entity') path
	cross join lateral split_part(path#>>'{}','.',1) property
)`;

const eventColumns = sql`
	'e:'||e.id as key,
	x.name as title,
	d.name as label,
	${eventSource} as source,
	coalesce(e.properties ? (d.history->>'calendarDate'),false) as "dateOnly",
	${eventOccurredAt} as "occurredAt",
	${instantText(sql`e.occurred_at`)} as "sortTime",
	case when p.id is null or (${pluginIsAvailable}) then '/e/'||x.id end as href,
	x.id as "itemId",
	coalesce(p.package_id,'')||':'||x.entity_schema_slug as "itemScope",
	d.history->'sentences' as sentences,
	d.history->'together' as together,
	p.id as "ownerId",
	coalesce(de.icon,'') as icon,
	e.properties as recorded,
	${describedProperties} as described,
	null::jsonb as details,
	null::text as "localDate",
	null::jsonb as "photoIds"`;

const eventsOf = (userId: UserId) => sql`
	from event e
	join entity x on x.id=e.entity_id
	left join plugin p on p.id=e.event_schema_plugin_id
	left join plugin_installation i on i.plugin_id=p.id and i.user_id=e.user_id
	left join definition_entity_schema de
		on de.plugin_revision_id is not distinct from p.active_revision_id and de.slug=x.entity_schema_slug
	left join definition_event_schema d on d.entity_schema_id=de.id and d.slug=e.event_schema_slug
	where e.user_id=${userId} and (x.user_id is null or x.user_id=${userId})`;

const eventRecords = (userId: UserId) => sql`select ${eventColumns} ${eventsOf(userId)}`;

const eventEvidence = (userId: UserId) => sql`
	select
		d.history->>'role' as role,
		x.properties->>(d.history->>'sessionStart') as start,
		${eventColumns}
	${eventsOf(userId)}`;

const answerDetails = sql`(
	select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('label',label,'value',value,'format',format)))
	from (${displayAnswers}) answers
)`;

const answerPhotoIds = sql`(
	select jsonb_agg(id)
	from jsonb_each(e.answers) a
	cross join lateral jsonb_array_elements_text(a.value->'ids') ids(id)
	where a.value->>'kind'='photos'
)`;

const personalRecords = (userId: UserId) => sql`
	select
		't:'||e.id as key,
		x.name as title,
		to_jsonb(t.definition->>'entryName') as label,
		'personal' as source,
		false as "dateOnly",
		${instantText(sql`e.occurred_at`)} as "occurredAt",
		${instantText(sql`e.occurred_at`)} as "sortTime",
		'/trackers/'||t.id||'?entry='||e.id as href,
		null::text as "itemId",
		't:'||t.id as "itemScope",
		null::jsonb as sentences,
		null::jsonb as together,
		null::text as "ownerId",
		'list' as icon,
		null::jsonb as recorded,
		null::jsonb as described,
		${answerDetails} as details,
		e.local_date as "localDate",
		${answerPhotoIds} as "photoIds"
	from personal_entry e
	join personal_item x on x.user_id=e.user_id and x.id=e.item_id
	join personal_tracker t on t.user_id=e.user_id and t.id=e.tracker_id
	where e.user_id=${userId}`;

const recordColumns = sql`key,title,label,source,"dateOnly","occurredAt","sortTime",href,"itemId","itemScope",sentences,together,"ownerId",icon,recorded,described,details,"localDate","photoIds"`;

const allRecords = (events: SQL, entries: SQL) => sql`(
	select ${recordColumns} from (${events}) event_records
	union all
	select ${recordColumns} from (${entries}) personal_records
) records`;

const partOfNamesQuery = (userId: UserId, wanted: readonly PartOfPath[]) => sql`
with recursive steps as (
	select w.key,w.path,w."ownerId",w."itemId" as at,0 as depth
	from jsonb_to_recordset(${stableStringify(wanted)}::jsonb)
		as w(key text,path jsonb,"ownerId" text,"itemId" text)
	union all
	select s.key,s.path,s."ownerId",r.source_entity_id,s.depth+1
	from steps s
	join relationship r on r.target_entity_id=s.at
		and r.relationship_schema_plugin_id=s."ownerId"
		and r.relationship_schema_slug=s.path->>s.depth
		and (r.user_id is null or r.user_id=${userId})
)
select s.key,s.path,min(x.name) as name
from steps s
join entity x on x.id=s.at
where s.depth=jsonb_array_length(s.path) and (x.user_id is null or x.user_id=${userId})
group by s.key,s.path`;

const recentRecordsQuery = (userId: UserId, trackerIds: readonly string[]) => sql`
with sources as (
	select p.id,d.slug,array_agg(de.slug) as types
	from plugin p
	join plugin_installation i on i.plugin_id=p.id and i.user_id=${userId}
	join definition_entity_schema de on de.plugin_revision_id=p.active_revision_id
	join definition_event_schema d on d.entity_schema_id=de.id
	where d.history is not null and (d.history->>'component') is distinct from 'true'
	group by p.id,d.slug,d.history ? 'together'
), candidates as materialized (
	select recent.id
	from sources s
	cross join lateral (
		select e.id
		from event e
		where e.user_id=${userId}
			and e.event_schema_plugin_id=s.id
			and e.event_schema_slug=s.slug
			and e.occurred_at<=now()
			and exists(select 1 from entity x where x.id=e.entity_id and x.entity_schema_slug=any(s.types))
		order by e.occurred_at desc,e.created_at desc,e.id collate "C" desc
		limit 12
	) recent
)
select * from ${allRecords(
	sql`${eventRecords(userId)} and e.id in (select id from candidates)`,
	sql`${personalRecords(userId)} and ${inArray(sql`t.id`, trackerIds)} and e.occurred_at<=now()
		order by e.occurred_at desc,e.id desc limit 32`,
)}
where href is not null and "occurredAt" is not null
order by "sortTime" desc,key desc`;

/** Items counted by scope on each of the last seven days, and over all of them where `date` is null. */
const weekCountsQuery = (userId: UserId, trackerIds: readonly string[], zone: TimeZone) => sql`
with dates as (
	select (now() at time zone ${zone})::date-i as day from generate_series(0,6) i
), event_items as (
	select
		case
			when ${isCalendarDate} then (${calendarDate})::date
			else (e.occurred_at at time zone ${zone})::date
		end as day,
		p.package_id||':'||de.slug as scope,
		de.name||coalesce(d.history->'totalName','{}'::jsonb) as name,
		case
			when d.history->>'countedBy'='session' then coalesce(e.session_entity_id,e.entity_id)
			else e.entity_id
		end as item
	from event e
	join entity x on x.id=e.entity_id
	join plugin p on p.id=e.event_schema_plugin_id
	join plugin_installation i on i.plugin_id=p.id and i.user_id=e.user_id
	join definition_entity_schema de
		on de.plugin_revision_id=p.active_revision_id and de.slug=x.entity_schema_slug
	join definition_event_schema d on d.entity_schema_id=de.id and d.slug=e.event_schema_slug
	where ${pluginIsAvailable}
		and (${unknownDate}) is distinct from 'true'
		and e.user_id=${userId}
		and e.occurred_at>=now()-interval '8 days'
		and e.occurred_at<=now()
		and (x.user_id is null or x.user_id=${userId})
		and d.history is not null
		and (d.history->>'component') is distinct from 'true'
), entry_items as (
	select
		coalesce(e.local_date::date,(e.occurred_at at time zone ${zone})::date) as day,
		't:'||e.tracker_id as scope,
		null::jsonb as name,
		e.id as item
	from personal_entry e
	where e.user_id=${userId} and e.occurred_at<=now() and ${inArray(sql`e.tracker_id`, trackerIds)}
), items as (
	select day,scope,name,item from event_items
	union all
	select day,scope,name,item from entry_items
)
select to_char(d.day,'YYYY-MM-DD') as date,m.scope,m.name,count(distinct m.item)::int as count
from dates d
left join items m on m.day=d.day
group by grouping sets ((d.day,m.scope,m.name),(m.scope,m.name))
order by d.day,m.scope`;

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
				partOfNamesQuery(userId, wanted),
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
				sql`select key,title from ${allRecords(eventRecords(userId), personalRecords(userId))} where ${inArray(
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
		const seen = new Set<string>();
		const rows = yield* session.run((db) =>
			db.execute<Occurrence>(recentRecordsQuery(userId, trackerIds), "objects"),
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
			}>(weekCountsQuery(userId, trackerIds, zone), "objects"),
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
select * from ${allRecords(eventRecords(userId), personalRecords(userId))}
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
select * from (${eventEvidence(user.id)}) evidence
where href is not null and ${inArray(sql`"ownerId"`, owners)} and
((role='completion' and "itemScope"=${input.completion}) or (role='session' and "itemScope"=${input.session}))
order by "sortTime" desc,key desc limit 10001`,
				"objects",
			),
		);
		return groupWeeks(rows, user.preferences, input.count);
	});
	return { weeks, history, validLinks, journalMoments };
};
