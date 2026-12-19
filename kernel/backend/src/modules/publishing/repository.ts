import {
	type PageDraft,
	type PublicAddress,
	publicPath,
} from "@ryot-io/contract/modules/publishing/schemas";
import type { UserId } from "@ryot-io/contract/schema/brands";
import {
	and,
	asc,
	eq,
	gt,
	inArray,
	isNotNull,
	isNull,
	lt,
	ne,
	notExists,
	or,
	sql,
} from "drizzle-orm";
import { Array as Arr, Context, Effect, Layer } from "effect";

import { INSERT_BATCH_ROWS, insertRows } from "#platform/db/insert-many";
import { DatabaseSession } from "#platform/db/session";
import {
	relationship,
	sharedEdition as edition,
	sharedImage as image,
	sharedLink as link,
	sharedPage as page,
	sharedRow as row,
	sharedSection as section,
	user,
} from "#schema/tables/combined";

/** Failed refreshes in a row before the owner is asked to look. */
const ATTENTION_FAILURES = 3;
const REFRESH_INTERVAL = sql`interval '5 minutes'`;
const DUE_SECTIONS = 100;

const unexpired = or(isNull(link.expiresAt), gt(link.expiresAt, sql`now()`));
const byOwner = (userId: UserId, id: string) => and(eq(page.userId, userId), eq(page.id, id));

/** Holds while the link or public page a visitor came through still allows reading. */
const granted = (id: string, hash: string) =>
	and(
		eq(page.id, id),
		isNull(user.disabledAt),
		isNull(user.retiringAt),
		or(
			and(eq(page.audience, "public"), eq(page.publicKey, hash)),
			and(
				ne(page.audience, "private"),
				sql`exists(select 1 from shared_link l where l.page_id=${page.id} and l.link_hash=${hash} and (l.expires_at is null or l.expires_at>now()))`,
			),
		),
	);

const hidden = (subject: ReturnType<typeof sql>) =>
	sql`exists(select 1 from hidden_entity h where h.entity_id=${subject} and (h.user_id is null or h.user_id=${page.userId}))`;

/** Leaves out hidden items, the parts of a hidden item, and items taken out of their collection. */
const visibleRow = () =>
	and(
		or(eq(row.memberOnly, false), isNotNull(row.membershipId)),
		sql`not ${hidden(sql`${row.subject}`)}`,
		or(
			isNull(row.part),
			sql`not exists(select 1 from shared_row main where main.section_id=${row.sectionId} and main.part is null and ${hidden(sql`main.subject`)})`,
		),
	);

const attention = sql<boolean>`exists(select 1 from shared_section s join shared_edition e on e.id=s.edition_id where e.page_id=${page.id} and s.rule is not null and (s.next_refresh_at is null or s.failures>=${ATTENTION_FAILURES}))`;

const pageSelection = {
	attention,
	id: page.id,
	draft: page.draft,
	address: page.address,
	openedAt: page.openedAt,
	audience: page.audience,
	publicKey: page.publicKey,
	community: page.community,
	revision: page.draftRevision,
	published: sql<boolean>`${edition.id} is not null`,
	changed: sql<boolean>`${edition.id} is not null and ${edition.draft} is distinct from ${page.draft}`,
};

type NewRow = typeof row.$inferInsert;
type NewSection = Omit<typeof section.$inferInsert, "editionId">;
type NewEdition = {
	readonly draft: PageDraft;
	readonly community: boolean;
	readonly byline: null | string;
	readonly coverId: null | string;
	readonly rows: readonly NewRow[];
	readonly sections: readonly NewSection[];
};

const rowSelection = {
	key: row.key,
	name: row.name,
	part: row.part,
	image: image.jpeg,
	values: row.values,
	section: row.sectionId,
};
const visibleRows = (pageId: string, hash: string) => and(granted(pageId, hash), visibleRow());

/** Rows inserted together name the same columns. */
const completeRow = (item: NewRow) => ({
	...item,
	part: item.part ?? null,
	imageId: item.imageId ?? null,
	memberOnly: item.memberOnly ?? false,
	membershipId: item.membershipId ?? null,
});

export class PublishingRepository extends Context.Service<PublishingRepository>()(
	"@ryot-io/kernel-backend/modules/publishing/repository/PublishingRepository",
	{
		make: Effect.gen(function* () {
			const db = yield* DatabaseSession;

			const find = (owner: UserId, id: string) =>
				db.run((q) =>
					q
						.select(pageSelection)
						.from(page)
						.leftJoin(edition, eq(edition.pageId, page.id))
						.where(byOwner(owner, id))
						.pipe(Effect.map(([found]) => found)),
				);

			const list = (owner: UserId) =>
				db.run((q) =>
					q
						.select(pageSelection)
						.from(page)
						.leftJoin(edition, eq(edition.pageId, page.id))
						.where(eq(page.userId, owner))
						.orderBy(sql`${page.updatedAt} desc`, asc(page.id)),
				);

			/** The first items of each published page, enough to recognize it by. */
			const thumbnails = (owner: UserId, perPage: number) =>
				db.run((q) => {
					const ranked = q
						.select({
							page: sql<string>`${page.id}`.as("ranked_page"),
							name: sql<string>`${row.name}`.as("ranked_name"),
							image: sql<null | string>`${image.jpeg}`.as("ranked_image"),
							rank: sql<number>`row_number() over (partition by ${page.id} order by ${section.position}, ${row.ordinal})`.as(
								"ranked_rank",
							),
						})
						.from(page)
						.innerJoin(edition, eq(edition.pageId, page.id))
						.innerJoin(section, eq(section.editionId, edition.id))
						.innerJoin(row, eq(row.sectionId, section.id))
						.leftJoin(image, eq(image.id, row.imageId))
						.where(
							and(
								eq(page.userId, owner),
								inArray(section.kind, ["list", "item"]),
								isNull(row.part),
								visibleRow(),
							),
						)
						.as("ranked");
					return q
						.select({ page: ranked.page, name: ranked.name, image: ranked.image })
						.from(ranked)
						.where(sql`${ranked.rank} <= ${perPage}`)
						.orderBy(ranked.page, ranked.rank);
				});

			const covers = (owner: UserId) =>
				db.run((q) =>
					q
						.select({ page: page.id, jpeg: image.jpeg })
						.from(page)
						.innerJoin(edition, eq(edition.pageId, page.id))
						.innerJoin(image, eq(image.id, edition.coverId))
						.where(eq(page.userId, owner)),
				);

			const create = Effect.fn("PublishingRepository.create")(function* (
				owner: UserId,
				id: string,
				draft: PageDraft,
			) {
				yield* db.run((q) => q.insert(page).values({ id, draft, userId: owner }));
			});

			/** Null when the draft has moved on from the given revision. */
			const save = (owner: UserId, id: string, revision: number, draft: PageDraft) =>
				db.run((q) =>
					q
						.update(page)
						.set({ draft, draftRevision: sql`${page.draftRevision}+1` })
						.where(and(byOwner(owner, id), eq(page.draftRevision, revision)))
						.returning({ revision: page.draftRevision })
						.pipe(Effect.map(([saved]) => saved?.revision ?? null)),
				);

			const remove = (owner: UserId, id: string) =>
				db.run((q) => q.delete(page).where(byOwner(owner, id)));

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
						.orderBy(sql`${link.label} nulls first`, asc(link.id)),
				);

			const findLink = (pageId: string, id: string) =>
				db.run((q) =>
					q
						.select()
						.from(link)
						.where(and(eq(link.pageId, pageId), eq(link.id, id)))
						.pipe(Effect.map(([found]) => found)),
				);

			const addLink = (value: typeof link.$inferInsert) =>
				db.run((q) => q.insert(link).values(value));

			const replaceLink = (
				id: string,
				credentials: Pick<typeof link.$inferInsert, "secret" | "linkHash">,
			) =>
				db.run((q) =>
					q
						.update(link)
						.set({ ...credentials, openedAt: null })
						.where(eq(link.id, id)),
				);

			const removeLink = (pageId: string, id: string) =>
				db.run((q) =>
					q
						.delete(link)
						.where(and(eq(link.pageId, pageId), eq(link.id, id), isNotNull(link.label))),
				);

			/** Deletes everything visitors could read or open, and keeps the draft and its address. */
			const withdraw = Effect.fn("PublishingRepository.withdraw")(function* (id: string) {
				yield* db.run((q) => q.delete(link).where(eq(link.pageId, id)));
				yield* db.run((q) => q.delete(edition).where(eq(edition.pageId, id)));
				yield* db.run((q) => q.delete(image).where(eq(image.pageId, id)));
				yield* db.run((q) =>
					q
						.update(page)
						.set({ openedAt: null, publicKey: null, community: false, audience: "private" })
						.where(eq(page.id, id)),
				);
			});

			const linkOnly = (id: string) =>
				db.run((q) =>
					q.update(page).set({ publicKey: null, audience: "link" }).where(eq(page.id, id)),
				);

			/** One person owns a profile name, and keeps one. False when the address is taken. */
			const makePublic = Effect.fn("PublishingRepository.makePublic")(function* (
				owner: UserId,
				id: string,
				address: PublicAddress,
				publicKey: string,
			) {
				yield* db.run((q) =>
					q.execute(sql`select pg_advisory_xact_lock(hashtext(${address.handle}))`),
				);
				const handle = sql`${page.address}->>'handle'`;
				const conflicts = yield* db.run((q) =>
					q
						.select({ id: page.id })
						.from(page)
						.where(
							and(
								ne(page.id, id),
								or(
									eq(page.publicPath, publicPath(address)),
									and(ne(page.userId, owner), sql`${handle}=${address.handle}`),
									and(eq(page.userId, owner), sql`${handle}<>${address.handle}`),
								),
							),
						)
						.limit(1),
				);
				if (conflicts.length > 0) {
					return false;
				}
				yield* db.run((q) =>
					q
						.update(page)
						.set({ address, publicKey, audience: "public", publicPath: publicPath(address) })
						.where(eq(page.id, id)),
				);
				return true;
			});

			const images = (pageId: string) =>
				db.run((q) =>
					q
						.select({
							id: image.id,
							source: image.source,
							bytes: sql<number>`coalesce(length(${image.jpeg}),0)`,
						})
						.from(image)
						.where(eq(image.pageId, pageId)),
				);

			const addImages = (values: readonly (typeof image.$inferInsert)[]) =>
				values.length === 0
					? Effect.void
					: Effect.asVoid(
							db.run((q) =>
								q
									.insert(image)
									.values([...values])
									.onConflictDoNothing({ target: [image.pageId, image.source] }),
							),
						);

			/** Drops images nothing shows any more, and those to try again next time. */
			const sweepImages = (pageId: string) =>
				db.run((q) =>
					q
						.delete(image)
						.where(
							and(
								eq(image.pageId, pageId),
								or(
									isNull(image.jpeg),
									and(
										notExists(
											q.select({ id: row.imageId }).from(row).where(eq(row.imageId, image.id)),
										),
										notExists(
											q
												.select({ id: edition.coverId })
												.from(edition)
												.where(eq(edition.coverId, image.id)),
										),
									),
								),
							),
						),
				);

			/** The keys visitors may already link to, by section, part and subject. */
			const rowKeys = (pageId: string) =>
				db.run((q) =>
					q
						.select({
							key: row.key,
							part: row.part,
							subject: row.subject,
							section: sql<string>`${section.source}->>'id'`,
						})
						.from(row)
						.innerJoin(section, eq(section.id, row.sectionId))
						.innerJoin(edition, eq(edition.id, section.editionId))
						.where(eq(edition.pageId, pageId))
						.orderBy(row.ordinal),
				);

			const addRows = Effect.fnUntraced(function* (rows: readonly NewRow[]) {
				for (const batch of Arr.chunksOf(rows, INSERT_BATCH_ROWS)) {
					yield* db.run((q) => insertRows(q, row, batch.map(completeRow)));
				}
			});

			const replaceEdition = Effect.fn("PublishingRepository.replaceEdition")(function* (
				pageId: string,
				id: string,
				{ rows, draft, byline, coverId, sections, community }: NewEdition,
			) {
				yield* db.run((q) => q.delete(edition).where(eq(edition.pageId, pageId)));
				yield* db.run((q) => q.insert(edition).values({ id, draft, byline, pageId, coverId }));
				if (sections.length > 0) {
					yield* db.run((q) =>
						q.insert(section).values(sections.map((item) => ({ ...item, editionId: id }))),
					);
				}
				yield* addRows(rows);
				yield* db.run((q) =>
					q
						.update(page)
						.set({
							community,
							audience: sql`case when ${page.audience}='private' then 'link' else ${page.audience} end`,
						})
						.where(eq(page.id, pageId)),
				);
				yield* sweepImages(pageId);
			});

			/** Which of these collection memberships still exist, held until the transaction ends. */
			const memberships = Effect.fnUntraced(function* (ids: readonly string[]) {
				const found = new Set<string>();
				for (const batch of Arr.chunksOf(ids, INSERT_BATCH_ROWS)) {
					const rows = yield* db.run((q) =>
						q
							.select({ id: relationship.id })
							.from(relationship)
							.where(inArray(relationship.id, batch))
							.for("key share"),
					);
					for (const { id } of rows) {
						found.add(id);
					}
				}
				return found;
			});

			const refreshable = and(
				ne(page.audience, "private"),
				isNotNull(section.nextRefreshAt),
				isNull(user.disabledAt),
				isNull(user.retiringAt),
			);

			/** Sections waiting for a refresh, taking turns between accounts. */
			const due = db.run((q) =>
				q
					.select({
						id: section.id,
						owner: page.userId,
						lag: sql<number>`extract(epoch from now()-${section.nextRefreshAt})::int`,
					})
					.from(section)
					.innerJoin(edition, eq(edition.id, section.editionId))
					.innerJoin(page, eq(page.id, edition.pageId))
					.innerJoin(user, eq(user.id, page.userId))
					.where(and(refreshable, lt(section.nextRefreshAt, sql`now()`)))
					.orderBy(
						sql`row_number() over (partition by ${page.userId} order by ${section.nextRefreshAt})`,
						section.nextRefreshAt,
					)
					.limit(DUE_SECTIONS),
			);

			const refreshSource = (id: string) =>
				db.run((q) =>
					q
						.select({
							page: page.id,
							owner: user.id,
							name: user.name,
							email: user.email,
							image: user.image,
							rule: section.rule,
							digest: section.digest,
							source: section.source,
							preferences: user.preferences,
						})
						.from(section)
						.innerJoin(edition, eq(edition.id, section.editionId))
						.innerJoin(page, eq(page.id, edition.pageId))
						.innerJoin(user, eq(user.id, page.userId))
						.where(and(eq(section.id, id), refreshable))
						.pipe(Effect.map(([found]) => found)),
				);

			/** False once the section was published again, withdrawn or stopped. */
			const replaceRows = Effect.fn("PublishingRepository.replaceRows")(function* (
				id: string,
				pageId: string,
				content: Pick<
					typeof section.$inferInsert,
					"kind" | "chart" | "digest" | "period" | "columns"
				>,
				rows: readonly NewRow[],
			) {
				const updated = yield* db.run((q) =>
					q
						.update(section)
						.set({
							...content,
							failures: 0,
							chart: content.chart ?? null,
							period: content.period ?? null,
							nextRefreshAt: sql`now()+${REFRESH_INTERVAL}`,
						})
						.where(and(eq(section.id, id), isNotNull(section.nextRefreshAt)))
						.returning({ id: section.id }),
				);
				if (updated.length === 0) {
					return false;
				}
				yield* db.run((q) => q.delete(row).where(eq(row.sectionId, id)));
				yield* addRows(rows);
				yield* sweepImages(pageId);
				return true;
			});

			const reschedule = (id: string, outcome: "failed" | "stopped" | "unchanged") =>
				db.run((q) =>
					q
						.update(section)
						.set(
							{
								stopped: { nextRefreshAt: null },
								unchanged: { failures: 0, nextRefreshAt: sql`now()+${REFRESH_INTERVAL}` },
								failed: {
									failures: sql`${section.failures}+1`,
									nextRefreshAt: sql`now()+${REFRESH_INTERVAL}*least(12,1+${section.failures})`,
								},
							}[outcome],
						)
						.where(and(eq(section.id, id), isNotNull(section.nextRefreshAt))),
				);

			const exchange = Effect.fn("PublishingRepository.exchange")(function* (
				pageId: string,
				hash: string,
			) {
				const opened = yield* db.run((q) =>
					q
						.update(link)
						.set({ openedAt: sql`now()` })
						.where(
							and(
								eq(link.pageId, pageId),
								eq(link.linkHash, hash),
								unexpired,
								sql`exists(select 1 from shared_page p join "user" u on u.id=p.user_id where p.id=${link.pageId} and p.audience<>'private' and u.disabled_at is null and u.retiring_at is null)`,
							),
						)
						.returning({ id: link.id }),
				);
				if (opened.length > 0) {
					yield* touch(pageId);
				}
				return opened.length > 0;
			});

			const touch = (pageId: string) =>
				db.run((q) =>
					q
						.update(page)
						.set({ openedAt: sql`now()`, updatedAt: sql`${page.updatedAt}` })
						.where(eq(page.id, pageId)),
				);

			const resolvePublic = (path: string, embed: boolean) =>
				db.run((q) =>
					q
						.select({
							id: page.id,
							key: page.publicKey,
							address: page.address,
							title: sql<string>`${edition.draft}->>'title'`,
						})
						.from(page)
						.innerJoin(user, eq(user.id, page.userId))
						.innerJoin(edition, eq(edition.pageId, page.id))
						.where(
							and(
								eq(page.publicPath, path),
								eq(page.audience, "public"),
								isNull(user.disabledAt),
								isNull(user.retiringAt),
								embed ? sql`${page.address}->>'embed'='true'` : undefined,
							),
						)
						.pipe(Effect.map(([found]) => found)),
				);

			const readEdition = (pageId: string, hash: string) =>
				db.run((q) =>
					q
						.select({
							id: edition.id,
							cover: image.jpeg,
							draft: edition.draft,
							byline: edition.byline,
						})
						.from(page)
						.innerJoin(user, eq(user.id, page.userId))
						.innerJoin(edition, eq(edition.pageId, page.id))
						.leftJoin(image, eq(image.id, edition.coverId))
						.where(granted(pageId, hash))
						.pipe(Effect.map(([found]) => found)),
				);

			const readSections = (editionId: string) =>
				db.run((q) =>
					q
						.select({
							id: section.id,
							kind: section.kind,
							chart: section.chart,
							period: section.period,
							source: section.source,
							columns: section.columns,
						})
						.from(section)
						.where(eq(section.editionId, editionId))
						.orderBy(section.position),
				);

			/** One more row than asked tells whether there are more. */
			const readRows = (
				pageId: string,
				hash: string,
				sectionId: string,
				{ after, limit }: { readonly after?: string; readonly limit?: number },
			) =>
				db.run((q) => {
					const rows = q
						.select(rowSelection)
						.from(row)
						.innerJoin(section, eq(section.id, row.sectionId))
						.innerJoin(edition, eq(edition.id, section.editionId))
						.innerJoin(page, eq(page.id, edition.pageId))
						.innerJoin(user, eq(user.id, page.userId))
						.leftJoin(image, eq(image.id, row.imageId))
						.where(
							and(
								visibleRows(pageId, hash),
								eq(section.id, sectionId),
								after === undefined
									? undefined
									: sql`${row.ordinal} > (select c.ordinal from shared_row c where c.section_id=${sectionId} and c.key=${after})`,
							),
						)
						.orderBy(row.ordinal);
					return limit === undefined ? rows : rows.limit(limit);
				});

			const readRow = (pageId: string, hash: string, key: string) =>
				db.run((q) =>
					q
						.select(rowSelection)
						.from(row)
						.innerJoin(section, eq(section.id, row.sectionId))
						.innerJoin(edition, eq(edition.id, section.editionId))
						.innerJoin(page, eq(page.id, edition.pageId))
						.innerJoin(user, eq(user.id, page.userId))
						.leftJoin(image, eq(image.id, row.imageId))
						.where(and(visibleRows(pageId, hash), eq(row.key, key)))
						.limit(1),
				);

			return {
				due,
				find,
				list,
				save,
				links,
				touch,
				covers,
				create,
				images,
				remove,
				addLink,
				readRow,
				rowKeys,
				exchange,
				findLink,
				linkOnly,
				readRows,
				withdraw,
				addImages,
				makePublic,
				removeLink,
				reschedule,
				thumbnails,
				memberships,
				readEdition,
				replaceLink,
				replaceRows,
				readSections,
				refreshSource,
				resolvePublic,
				replaceEdition,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
