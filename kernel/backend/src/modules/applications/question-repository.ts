import type { QuestionSource } from "@ryot-io/contract/modules/applications/questions";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { eq, sql } from "drizzle-orm";
import { Effect } from "effect";

import type { DatabaseSession } from "#platform/db/session";
import { questionLibrary } from "#schema/tables/trackers";

import { occurrences } from "./history-repository";
import type { QuestionFact } from "./questions";

type Grant = Library["grants"][number];
type Library = typeof questionLibrary.$inferSelect;

export const questionRepository = (session: DatabaseSession["Service"]) => {
	const library = Effect.fnUntraced(function* (userId: UserId) {
		const [row] = yield* session.run((db) =>
			db.select().from(questionLibrary).where(eq(questionLibrary.userId, userId)),
		);
		return row ?? { userId, saved: [], grants: [], revision: 0 };
	});
	const saveLibrary = (row: Library) =>
		session.run((db) =>
			db
				.insert(questionLibrary)
				.values(row)
				.onConflictDoUpdate({
					target: questionLibrary.userId,
					set: { saved: row.saved, grants: row.grants, revision: row.revision },
				}),
		);
	const sources = (userId: UserId) =>
		session.run((db) =>
			db.execute<QuestionSource>(
				sql`
 select 't:'||id as key,to_jsonb(definition->>'name') as name,'entry' as role,definition->'fields' as fields
 from personal_tracker where user_id=${userId}
 union all
 select p.package_id||':'||x.slug||':'||e.slug,
 case when e.history->>'role' in ('session','completion') then x.name else e.name end,
 case when e.history->>'role' in ('session','completion') then e.history->>'role' else 'entry' end,coalesce(n.fields,'[]'::jsonb)
 from plugin p join plugin_installation i on i.plugin_id=p.id and i.user_id=${userId}
 join definition_entity_schema x on x.plugin_revision_id=p.active_revision_id
 join definition_event_schema e on e.entity_schema_id=x.id
 left join history_notes n on n.user_id=i.user_id and n.scope=p.package_id||':'||x.slug||':'||e.slug and n.target=''
 where p.status='active' and not i.is_hidden and i.health_reason is null and i.uninstalled_at is null
 and (e.history->>'role' in ('session','completion') or n.scope is not null)
 order by key`,
				"objects",
			),
		);
	const facts = (userId: UserId, source: string, fields: readonly string[] = [], grant?: Grant) => {
		const requested = fields.filter((field) => !grant || grant.fields.includes(field));
		const projection =
			requested.length === 0
				? sql`'{}'::jsonb`
				: sql`coalesce((select jsonb_object_agg(a.key,a.value) from jsonb_each(f.answers) a where a.key in (${sql.join(
						requested.map((id) => sql`${id}`),
						sql`,`,
					)})),'{}'::jsonb)`;
		const records = source.startsWith("t:")
			? sql`
 select 't:'||e.id as key,i.name as title,e.item_id as "itemId",e.created_at as created,e.answers,
 coalesce(e.local_date,to_char(e.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) as at
 from personal_entry e join personal_item i on i.user_id=e.user_id and i.id=e.item_id
 where e.user_id=${userId} and e.tracker_id=${source.slice(2)}`
			: sql`
 select r.key,r.title,r."itemId",r.created,coalesce(n.answers,'{}'::jsonb) as answers,
 case when r.role='session' then r.start when r."dateOnly" then left(r."occurredAt",10) else r."occurredAt" end as at
 from (${occurrences(userId, true)}) r left join history_notes n on n.user_id=${userId} and n.scope=r."eventScope" and n.target='event:'||r."eventId"
 where r.href is not null and r."eventScope"=${source}`;
		return session.run((db) =>
			db.execute<QuestionFact>(
				sql`
 select key,title,"itemId",at,${projection} as answers from (${records}) f
 ${grant ? sql`where (created<=${grant.since}::timestamptz and key in (select jsonb_array_elements_text(${JSON.stringify(grant.keys)}::jsonb))) or (${grant.future} and created>${grant.since}::timestamptz)` : sql``}
 order by at desc nulls last,key desc limit 10001`,
				"objects",
			),
		);
	};
	return { saveLibrary, questionFacts: facts, loadLibrary: library, questionSources: sources };
};
