import {
	type PublicAddress,
	publicPath,
	type ShareRequest,
	type ShareSource,
	type VisitorRead,
} from "@ryot-io/contract/modules/publishing/schemas";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { and, eq, gt, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { Array as Arr, Context, Effect, Layer } from "effect";

import { INSERT_BATCH_ROWS, insertRows } from "#platform/db/insert-many";
import { DatabaseSession } from "#platform/db/session";
import {
	sharedEdition as edition,
	sharedLink as link,
	sharedPage as page,
	sharedRow as row,
	user,
	userPlugin,
} from "#schema/tables/combined";

const additional = (hash?: string) =>
	sql`exists(select 1 from shared_link l where l.page_id=${page.id} and (l.expires_at is null or l.expires_at>now()) ${hash ? sql`and l.link_hash=${hash}` : sql.empty()})`;
const visible = () => or(isNotNull(page.linkHash), isNotNull(page.publicKey), additional());
const active = (id: string, hash: string) =>
	and(
		eq(page.id, id),
		isNotNull(page.edition),
		or(eq(page.linkHash, hash), eq(page.publicKey, hash), additional(hash)),
	);
const ruleFor = (owner: string | typeof page.userId) =>
	sql<string>`(select md5(coalesce(jsonb_agg(jsonb_build_array(installation_id,active_revision_id,health,is_definition_effective) order by installation_id)::text,'[]')) from user_plugin where user_id=${owner})`;
const allowed = () => and(isNull(user.disabledAt), isNull(user.retiringAt));
export const visiblePublishedRow = () =>
	and(
		or(
			sql`(case when ${row.section}=0 then ${edition.request}->>'automatic' else ${edition.request}->'sections'->(${row.section}-1)->>'automatic' end) is distinct from 'true'`,
			and(isNotNull(row.membershipId), eq(page.rule, ruleFor(page.userId))),
		),
		sql`not exists(select 1 from hidden_entity h where h.entity_id=${row.subject} and (h.user_id is null or h.user_id=${page.userId}))`,
	);

const sourceKey = (s: ShareSource) => stableStringify([s.kind, s.id]);
const byOwner = (userId: UserId, id: string) => and(eq(page.userId, userId), eq(page.id, id));
export class PublishingRepository extends Context.Service<PublishingRepository>()(
	"@ryot-io/kernel-backend/modules/publishing/repository/PublishingRepository",
	{
		make: Effect.gen(function* () {
			const db = yield* DatabaseSession;
			const find = (userId: UserId, id: string) =>
				db.run((q) =>
					q
						.select()
						.from(page)
						.where(byOwner(userId, id))
						.pipe(Effect.map(([p]) => p)),
				);
			const bySource = (userId: UserId, source: ShareSource) =>
				db.run((q) =>
					q
						.select()
						.from(page)
						.where(and(eq(page.userId, userId), eq(page.source, sourceKey(source))))
						.pipe(Effect.map(([p]) => p)),
				);
			const evidence = (userId: UserId, source: ShareSource) =>
				source.kind === "entry"
					? db.run((q) =>
							q
								.execute<{ digest: string }>(
									sql`select md5(jsonb_build_array(e.revision,t.definition->'revision',i.revision)::text) digest from personal_entry e join personal_tracker t on t.user_id=e.user_id and t.id=e.tracker_id join personal_item i on i.user_id=e.user_id and i.id=e.item_id where e.user_id=${userId} and e.id=${source.id}`,
									"objects",
								)
								.pipe(Effect.map(([r]) => r?.digest)),
						)
					: db.run((q) =>
							q
								.execute<{ digest: string }>(
									sql`
 with members as (
   select source_entity_id id, xmin::text stamp
   from relationship
   where user_id=${userId} and target_entity_id=${source.id}
     and relationship_schema_plugin_id is null and relationship_schema_slug='member-of'
     and ${source.kind === "collection"}
 ), subjects as (
   select id from members union select ${source.id}::text
 )
 select md5(jsonb_build_array(
   (select jsonb_agg(jsonb_build_array(e.id,e.xmin::text) order by e.id)
      from entity e join subjects s on s.id=e.id),
   (select jsonb_agg(jsonb_build_array(id,stamp) order by id) from members),
   (select jsonb_agg(h.id order by h.id) from hidden_entity h
      join subjects s on s.id=h.entity_id where h.user_id is null or h.user_id=${userId}),
   (select jsonb_agg(jsonb_build_array(installation_id,active_revision_id,health,is_definition_effective) order by installation_id)
      from user_plugin where user_id=${userId})
 )::text) digest`,
									"objects",
								)
								.pipe(Effect.map(([r]) => r?.digest)),
						);
			const approval = Effect.fnUntraced(function* (owner: UserId, request: ShareRequest) {
				return (yield* Effect.forEach([request, ...(request.sections ?? [])], (part) => {
					if (part.source) {
						return evidence(owner, part.source);
					}
					if (!("dataset" in part) || !part.dataset) {
						return Effect.succeed("");
					}
					const id = part.record?.id ?? "";
					return db.run((q) =>
						q
							.execute<{ digest: string }>(
								sql`select md5(jsonb_build_array(
 (select jsonb_build_array(e.xmin::text,e.entity_id) from event e where e.user_id=${owner} and e.id=${id}),
 (select jsonb_agg(jsonb_build_array(e.id,e.xmin::text) order by e.id) from entity e where e.id=${id} or e.id=(select entity_id from event where id=${id} and user_id=${owner})),
 (select jsonb_agg(h.id order by h.id) from hidden_entity h where h.user_id is null or h.user_id=${owner}),
 ${ruleFor(owner)})::text) digest`,
								"objects",
							)
							.pipe(Effect.map(([r]) => r?.digest)),
					);
				})).join(":");
			});
			const append = Effect.fn("PublishingRepository.append")(function* (
				items: readonly (typeof row.$inferInsert)[],
			) {
				for (const batch of Arr.chunksOf(items, INSERT_BATCH_ROWS)) {
					yield* db.run((q) =>
						insertRows(
							q,
							row,
							Array.from(batch, (item) => ({
								...item,
								value: item.value ?? null,
								membershipId: item.membershipId ?? null,
							})),
						),
					);
				}
			});
			const createPrivate = Effect.fn("PublishingRepository.createPrivate")(function* (
				owner: UserId,
				copy: typeof edition.$inferInsert,
			) {
				yield* db.run((q) =>
					q
						.insert(page)
						.values({
							userId: owner,
							id: copy.pageId,
							edition: copy.id,
							source: sourceKey(copy.request.source),
							entryId: copy.request.source.kind === "entry" ? copy.request.source.id : null,
						}),
				);
				yield* db.run((q) => q.insert(edition).values(copy));
			});
			const stage = Effect.fn("PublishingRepository.stage")(function* (
				owner: UserId,
				copy: typeof edition.$inferInsert,
				items: readonly (typeof row.$inferInsert)[],
			) {
				yield* db.run((q) =>
					q
						.insert(page)
						.values({
							userId: owner,
							id: copy.pageId,
							preparation: copy.id,
							source: sourceKey(copy.request.source),
							entryId: copy.request.source.kind === "entry" ? copy.request.source.id : null,
						})
						.onConflictDoUpdate({ target: page.id, set: { preparation: copy.id } }),
				);
				yield* db.run((q) =>
					q
						.delete(edition)
						.where(and(eq(edition.pageId, copy.pageId), isNotNull(edition.expiresAt))),
				);
				yield* db.run((q) => q.insert(edition).values(copy));
				yield* append(items);
			});
			const prepared = (owner: UserId, id: string) =>
				db.run((q) =>
					q
						.select({ p: page, e: edition })
						.from(edition)
						.innerJoin(page, eq(page.id, edition.pageId))
						.where(and(eq(page.userId, owner), eq(edition.id, id)))
						.pipe(Effect.map(([match]) => match)),
				);
			const list = (owner: UserId) =>
				db.run((q) =>
					q
						.select({
							page: page.id,
							title: edition.title,
							count: edition.count,
							address: page.address,
							openedAt: page.openedAt,
							request: edition.request,
							community: page.community,
							active: sql<boolean>`${visible()}`,
							paused: sql<boolean>`${page.failures}>0`,
							primary: sql<boolean>`${page.linkHash} is not null`,
						})
						.from(page)
						.innerJoin(edition, and(eq(page.edition, edition.id), eq(edition.pageId, page.id)))
						.where(eq(page.userId, owner))
						.orderBy(edition.title),
				);
			const activate = Effect.fn("PublishingRepository.activate")(function* (
				owner: UserId,
				id: string,
				copy: string,
				linkHash: null | string,
				secret: typeof page.$inferSelect.secret,
				automatic: boolean,
				community: boolean,
			) {
				yield* db.run((q) =>
					q
						.update(page)
						.set({
							secret,
							linkHash,
							community,
							failures: 0,
							edition: copy,
							preparation: null,
							rule: automatic ? ruleFor(owner) : null,
							nextRefreshAt: automatic ? sql`now()+interval '5 minutes'` : null,
						})
						.where(byOwner(owner, id)),
				);
				yield* db.run((q) =>
					q.update(edition).set({ expiresAt: null }).where(eq(edition.id, copy)),
				);
				yield* db.run((q) =>
					q.delete(edition).where(and(eq(edition.pageId, id), ne(edition.id, copy))),
				);
			});
			const remove = Effect.fn("PublishingRepository.remove")(function* (
				owner: UserId,
				id: string,
				key: string,
			) {
				const current = yield* find(owner, id);
				if (!current?.edition) {
					return;
				}
				const copy = current.edition;
				const removed = yield* db.run((q) =>
					q
						.delete(row)
						.where(and(eq(row.editionId, copy), eq(row.key, key)))
						.returning({ key: row.key }),
				);
				if (!removed.length) {
					return;
				}
				const [updated] = yield* db.run((q) =>
					q
						.update(edition)
						.set({ count: sql`${edition.count}-1` })
						.where(eq(edition.id, copy))
						.returning({ count: edition.count }),
				);
				if (!updated?.count) {
					yield* withdraw(owner, id, "stop");
					return;
				}
				yield* db.run((q) =>
					q
						.update(page)
						.set({ preparation: null, nextRefreshAt: null, failures: current.rule ? 1 : 0 })
						.where(byOwner(owner, id)),
				);
			});
			const withdraw = Effect.fn("PublishingRepository.withdraw")(function* (
				owner: UserId,
				id: string,
				action: "stop" | "delete" | "revoke",
				linkId?: string,
			) {
				if (action === "revoke" && linkId) {
					if (yield* find(owner, id)) {
						yield* db.run((q) =>
							q.delete(link).where(and(eq(link.pageId, id), eq(link.id, linkId))),
						);
					}
					return;
				}
				if (action === "delete") {
					yield* db.run((q) => q.delete(page).where(byOwner(owner, id)));
					return;
				}
				const [owned] = yield* db.run((q) =>
					q
						.update(page)
						.set({
							secret: null,
							linkHash: null,
							openedAt: null,
							preparation: null,
							...(action === "stop"
								? {
										rule: null,
										address: null,
										publicKey: null,
										publicPath: null,
										nextRefreshAt: null,
									}
								: {}),
						})
						.where(byOwner(owner, id))
						.returning({ edition: page.edition }),
				);
				if (owned?.edition && action === "stop") {
					yield* db.run((q) => q.delete(link).where(eq(link.pageId, id)));
					const current = owned.edition;
					yield* db.run((q) => q.delete(row).where(eq(row.editionId, current)));
					yield* db.run((q) => q.update(edition).set({ count: 0 }).where(eq(edition.id, current)));
				}
			});
			const links = (owner: UserId) =>
				db.run((q) =>
					q
						.select({
							id: link.id,
							page: link.pageId,
							label: link.label,
							openedAt: link.openedAt,
							expiresAt: link.expiresAt,
						})
						.from(link)
						.innerJoin(page, eq(page.id, link.pageId))
						.where(eq(page.userId, owner))
						.orderBy(link.label),
				);
			const getLink = (id: string, linkId: string) =>
				db.run((q) =>
					q
						.select()
						.from(link)
						.where(
							and(
								eq(link.pageId, id),
								eq(link.id, linkId),
								or(isNull(link.expiresAt), gt(link.expiresAt, sql`now()`)),
							),
						)
						.pipe(Effect.map(([value]) => value)),
				);
			const createLink = (value: typeof link.$inferInsert) =>
				db.run((q) => q.insert(link).values(value));
			const touch = (id: string, hash: string) =>
				db.run((q) =>
					q
						.update(link)
						.set({ openedAt: sql`now()` })
						.where(and(eq(link.pageId, id), eq(link.linkHash, hash))),
				);
			const changeAddress = Effect.fnUntraced(function* (
				owner: UserId,
				id: string,
				address: null | PublicAddress,
				key: null | string,
			) {
				const path = address ? publicPath(address) : null;
				if (address) {
					yield* db.run((q) =>
						q.execute(sql`select pg_advisory_xact_lock(hashtext(${address.handle}))`),
					);
					const conflict = yield* db.run((q) =>
						q
							.select({ id: page.id })
							.from(page)
							.where(
								and(
									ne(page.id, id),
									or(
										eq(page.publicPath, publicPath(address)),
										and(ne(page.userId, owner), sql`${page.address}->>'handle'=${address.handle}`),
										and(eq(page.userId, owner), sql`${page.address}->>'handle'<>${address.handle}`),
									),
								),
							)
							.limit(1),
					);
					if (conflict.length) {
						return false;
					}
				}
				const updated = yield* db.run((q) =>
					q
						.update(page)
						.set({ address, publicKey: key, publicPath: path, preparation: null })
						.where(
							and(byOwner(owner, id), isNotNull(page.edition), address ? visible() : undefined),
						)
						.returning({ id: page.id }),
				);
				return updated.length === 1;
			});
			const resolvePublic = (path: string, embed: boolean) =>
				db.run((q) =>
					q
						.select({
							id: page.id,
							key: page.publicKey,
							title: edition.title,
							address: page.address,
						})
						.from(page)
						.innerJoin(user, eq(user.id, page.userId))
						.innerJoin(edition, eq(edition.id, page.edition))
						.where(
							and(
								eq(page.publicPath, path),
								allowed(),
								embed ? sql`${page.address}->>'embed'='true'` : undefined,
								sql`exists(select 1 from ${row} where ${row.editionId}=${edition.id} and ${visiblePublishedRow()})`,
							),
						)
						.pipe(Effect.map(([p]) => p)),
				);
			const review = (owner: UserId, id: string) =>
				db.run((q) =>
					q
						.select({
							key: row.key,
							name: row.name,
							image: row.image,
							value: row.value,
							detail: row.detail,
							format: row.format,
							subject: row.subject,
							section: row.section,
							membershipId: row.membershipId,
						})
						.from(page)
						.innerJoin(edition, eq(edition.id, page.edition))
						.innerJoin(row, eq(row.editionId, page.edition))
						.where(and(byOwner(owner, id), visiblePublishedRow()))
						.orderBy(row.ordinal)
						.pipe(
							Effect.map((items) =>
								items.map(({ value, ...entry }) => (value === null ? entry : { ...entry, value })),
							),
						),
				);
			const itemKeys = (owner: UserId, id: string) =>
				db.run((q) =>
					q
						.select({ key: row.key, subject: row.subject, section: row.section })
						.from(page)
						.innerJoin(edition, eq(edition.id, page.edition))
						.innerJoin(row, eq(row.editionId, page.edition))
						.where(and(byOwner(owner, id), isNull(row.value), visiblePublishedRow()))
						.orderBy(row.ordinal),
				);
			const due = (id?: string, owner?: UserId) =>
				db.run((q) =>
					q
						.select({
							id: page.id,
							owner: user.id,
							rule: page.rule,
							name: user.name,
							email: user.email,
							image: user.image,
							edition: edition.id,
							title: edition.title,
							request: edition.request,
							evidence: edition.evidence,
							preferences: user.preferences,
							lag: sql<number>`extract(epoch from now()-${page.nextRefreshAt})::int`,
						})
						.from(page)
						.innerJoin(user, eq(user.id, page.userId))
						.innerJoin(edition, eq(edition.id, page.edition))
						.where(
							and(
								visible(),
								id ? eq(page.id, id) : undefined,
								isNull(page.preparation),
								isNotNull(page.rule),
								owner
									? and(eq(page.userId, owner), isNotNull(page.nextRefreshAt))
									: lt(page.nextRefreshAt, sql`now()`),
								isNull(user.disabledAt),
								isNull(user.retiringAt),
							),
						)
						.orderBy(
							sql`row_number() over (partition by ${page.userId} order by ${page.nextRefreshAt})`,
							page.nextRefreshAt,
						)
						.limit(8),
				);
			const reschedule = (id: string, copy: string, failed: boolean) =>
				db.run((q) =>
					q
						.update(page)
						.set({
							failures: failed ? sql`${page.failures}+1` : 0,
							nextRefreshAt: failed
								? sql`now()+interval '5 minutes'*least(12,1+${page.failures})`
								: sql`now()+interval '5 minutes'`,
						})
						.where(and(eq(page.id, id), eq(page.edition, copy), isNotNull(page.nextRefreshAt))),
				);
			const rule = (owner: UserId) =>
				db.run((q) =>
					q
						.select({ digest: ruleFor(owner) })
						.from(user)
						.where(eq(user.id, owner))
						.pipe(Effect.map(([v]) => v?.digest)),
				);
			const exchange = (id: string, hash: string) =>
				db.run((q) =>
					q
						.update(page)
						.set({
							openedAt: sql`case when ${page.linkHash}=${hash} then now() else ${page.openedAt} end`,
						})
						.where(
							and(
								active(id, hash),
								sql`exists(select 1 from ${user} where ${user.id}=${page.userId} and ${user.disabledAt} is null and ${user.retiringAt} is null)`,
							),
						)
						.returning({ id: page.id }),
				);
			const activePlots = (owner: string) =>
				db.run((q) =>
					q
						.select({ revision: userPlugin.activeRevisionId })
						.from(userPlugin)
						.where(
							and(
								eq(userPlugin.userId, owner),
								eq(userPlugin.health, "ready"),
								eq(userPlugin.isExecutable, true),
								eq(userPlugin.isDefinitionEffective, true),
							),
						)
						.pipe(Effect.map((rows) => new Set(rows.map((item) => item.revision)))),
				);
			const read = ({ item, after, page: id }: VisitorRead, hash: string, limit: number) =>
				db.run((q) =>
					q
						.select({
							key: row.key,
							name: row.name,
							image: row.image,
							value: row.value,
							detail: row.detail,
							format: row.format,
							owner: page.userId,
							section: row.section,
							title: edition.title,
							request: edition.request,
							cursor: sql<string>`md5(${edition.id} || ${row.key})`,
						})
						.from(page)
						.innerJoin(user, eq(user.id, page.userId))
						.innerJoin(edition, and(eq(edition.id, page.edition), eq(edition.pageId, page.id)))
						.innerJoin(row, eq(row.editionId, edition.id))
						.where(
							and(
								active(id, hash),
								allowed(),
								visiblePublishedRow(),
								item ? eq(row.key, item) : undefined,
								after
									? sql`${row.ordinal} > (
 select cursor_row.ordinal from shared_row cursor_row
 where cursor_row.edition_id=(select edition from shared_page where id=${id})
 and md5(cursor_row.edition_id || cursor_row.key)=${after}
 )`
									: undefined,
							),
						)
						.orderBy(row.ordinal)
						.limit(limit)
						.pipe(
							Effect.map((items) =>
								items.map(({ value, ...entry }) => (value === null ? entry : { ...entry, value })),
							),
						),
				);
			const expire = db.transaction(
				Effect.gen(function* () {
					const expired = yield* db.run((q) =>
						q
							.delete(edition)
							.where(lt(edition.expiresAt, sql`now()`))
							.returning({ id: edition.id, pageId: edition.pageId }),
					);
					for (const e of expired) {
						const match = and(eq(page.id, e.pageId), eq(page.preparation, e.id));
						yield* db.run((q) => q.delete(page).where(and(match, isNull(page.edition))));
						yield* db.run((q) => q.update(page).set({ preparation: null }).where(match));
					}
				}),
			);
			return {
				due,
				rule,
				find,
				list,
				read,
				links,
				touch,
				stage,
				append,
				review,
				expire,
				remove,
				getLink,
				itemKeys,
				approval,
				bySource,
				evidence,
				prepared,
				activate,
				withdraw,
				exchange,
				createLink,
				reschedule,
				activePlots,
				createPrivate,
				changeAddress,
				resolvePublic,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
