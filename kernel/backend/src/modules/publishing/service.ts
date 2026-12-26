import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import {
	type AudienceChange,
	type LinkReference,
	type NewLink,
	type OwnedPage,
	type PageDraft,
	type PageSection,
	type PreviewContent,
	type PublicVisit,
	type PublishedContent,
	type PublishPage,
	type PublishProgress,
	type SavePage,
	sectionKeepsUpdated,
	type SharedPageSummary,
	type SharePreview,
	shareSubject,
	type VisitorAccess,
	type VisitorRows,
} from "@ryot-io/contract/modules/publishing/schemas";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Clock, Context, DateTime, Duration, Effect, Layer, Predicate, Schema } from "effect";

import { ApplicationsService } from "#modules/applications/service";
import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { PluginConfigEncryptionKey } from "#modules/plugins/configuration/encryption-key";
import { AppConfig } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";
import { EntitlementService } from "#platform/entitlements";
import { generateOpaqueTicket, makeOpaqueTickets } from "#platform/http/opaque-tickets";
import { MessageRegistry } from "#platform/messages";
import { TransientValues } from "#platform/transient-values";

import { makeDraftWriter } from "./drafts";
import { entryOf, makePageEditions, publishedRows } from "./edition";
import { sharingError, unavailable } from "./errors";
import { imageSource } from "./images";
import { makePublishingRepository } from "./repository";
import { makePageResolver, pageDigest, type ResolvedSection, type Viewer } from "./resolve";
import { makePageSources } from "./sources";

const LINK_PURPOSE = "ryot/shared-page/link";
/** A class or an office can open a page at once from one address. */
const EXCHANGES_PER_MINUTE = 120;
/** Keeps each publish call well inside a request's lifetime. */
const ENCODING_BUDGET_MS = 8000;
const PREVIEW_ROWS = 24;
const THUMBNAIL_ITEMS = 6;
const VISITOR_ROWS = 24;
/** Long pages start each list shorter, so the first read stays small. */
const VISITOR_ROWS_LONG_PAGE = 12;
const LONG_PAGE_SECTIONS = 4;

type StoredPage = NonNullable<
	Effect.Success<ReturnType<Effect.Success<typeof makePublishingRepository>["find"]>>
>;

const text = (key: "body" | "heading" | "introduction", value: string | undefined) =>
	value ? { [key]: value } : {};

const ownWords = (section: PageSection) => ({
	...text("body", section.body),
	...text("heading", section.heading),
	...(section.kind === "list" ? { show: section.show } : {}),
	...(section.kind === "link" ? { url: section.url } : {}),
});

const hasContent = ({ kind, rows }: ResolvedSection) =>
	kind === "text" || kind === "link" || rows.length > 0;

/** Community shares one list or item as it is. Everything else is Pro. */
export const needsPro = ({ cover, accent, sections }: PageDraft) =>
	cover !== undefined ||
	accent !== "default" ||
	sections.length > 1 ||
	sections.some(
		(section) =>
			(section.kind !== "list" && section.kind !== "item") ||
			section.keepUpdated ||
			(section.kind === "list" && section.filter !== undefined),
	);

/** The context binds a link's secret to its owner, page and link. */
const linkContext = (owner: UserId, page: string, link: string) => ({
	userId: owner,
	id: `${page}/${link}`,
});

const bylineOf = (user: CurrentUserValue, draft: PageDraft) => (draft.byline ? user.name : null);

const previewRow = (
	{ name, part, image, values }: ResolvedSection["rows"][number],
	index: number,
): PreviewContent["sections"][number]["items"][number] => ({
	name,
	image,
	values,
	key: String(index),
	...(part === null ? {} : { part }),
});

const previewSection = ({
	rows,
	kind,
	chart,
	period,
	source,
	columns,
}: ResolvedSection): PreviewContent["sections"][number] => ({
	...ownWords(source),
	kind,
	columns,
	next: null,
	id: source.id,
	...(chart ? { chart } : {}),
	...(period ? { period } : {}),
	items: rows.slice(0, kind === "series" ? undefined : PREVIEW_ROWS).map(previewRow),
});

export class PublishingService extends Context.Service<PublishingService>()(
	"@ryot-io/kernel-backend/modules/publishing/service/PublishingService",
	{
		make: Effect.gen(function* () {
			const config = yield* AppConfig;
			const db = yield* DatabaseSession;
			const values = yield* TransientValues;
			const resolver = yield* makePageResolver;
			const repo = yield* makePublishingRepository;
			const editions = yield* makePageEditions(repo);
			const sources = makePageSources(resolver, yield* MessageRegistry);
			const keys = yield* PluginConfigEncryptionKey;
			const entitlements = yield* EntitlementService;
			const admission = yield* makeAccountAdmission;
			const saveDraft = yield* makeDraftWriter;
			const applications = yield* ApplicationsService;

			const grants = makeOpaqueTickets({
				values,
				unavailable,
				ttlSeconds: 3600,
				invalid: unavailable,
				key: (hash) => `share:${hash}`,
				codec: Schema.fromJsonString(Schema.Struct({ id: Schema.String, hash: Schema.String })),
			});

			const enabled = config.server.disablePublications
				? Effect.fail(sharingError("disabled"))
				: Effect.void;
			const proOnly = Effect.flatMap(entitlements.has("pro"), (pro) =>
				pro ? Effect.void : Effect.fail(sharingError("pro")),
			);

			const write = <A, E, R>(owner: UserId, effect: Effect.Effect<A, E, R>) =>
				db.transaction(
					Effect.gen(function* () {
						yield* db.acquireUserWriteLock(owner);
						yield* admission.admitAccount(owner);
						return yield* effect;
					}),
				);

			const owned = (owner: UserId, id: string) =>
				Effect.filterOrFail(repo.find(owner, id), Predicate.isNotNullish, unavailable);

			const newCredentials = Effect.fnUntraced(function* (
				owner: UserId,
				page: string,
				link: string,
			) {
				const token = generateOpaqueTicket();
				const secret = yield* (yield* keys.load)
					.encryptWithSubkey(LINK_PURPOSE, token, linkContext(owner, page, link))
					.pipe(Effect.mapError(unavailable));
				return { token, stored: { secret, linkHash: sha256Hex(token) } };
			});

			const linkUrl = (page: string, token: string) => ({
				url: `${config.frontendUrl}/s/${page}#${token}`,
			});

			const summaries = Effect.fnUntraced(function* (owner: UserId, pages: readonly StoredPage[]) {
				const links = Map.groupBy(yield* repo.links(owner), ({ page }) => page);
				const thumbnails = Map.groupBy(
					yield* repo.thumbnails(owner, THUMBNAIL_ITEMS),
					({ page }) => page,
				);
				const covers = new Map((yield* repo.covers(owner)).map(({ page, jpeg }) => [page, jpeg]));
				return pages.map((page): SharedPageSummary => {
					const [first] = page.draft.sections;
					return {
						page: page.id,
						address: page.address,
						changed: page.changed,
						draft: !page.published,
						audience: page.audience,
						title: page.draft.title,
						accent: page.draft.accent,
						attention: page.attention,
						cover: covers.get(page.id) ?? null,
						subject: first ? shareSubject(first) : null,
						openedAt: page.openedAt?.toISOString() ?? null,
						items: (thumbnails.get(page.id) ?? []).map(({ name, image }) => ({ name, image })),
						links: (links.get(page.id) ?? []).map(({ id, label, openedAt, expiresAt }) => ({
							id,
							label,
							openedAt: openedAt?.toISOString() ?? null,
							expiresAt: expiresAt?.toISOString() ?? null,
						})),
					};
				});
			});

			const pages = Effect.fn("Publishing.pages")(function* (owner: UserId) {
				return yield* summaries(owner, yield* repo.list(owner));
			});

			const page = Effect.fn("Publishing.page")(function* (owner: UserId, id: string) {
				const found = yield* owned(owner, id);
				const [summary] = yield* summaries(owner, [found]);
				return summary
					? ({ summary, draft: found.draft, revision: found.revision } satisfies OwnedPage)
					: yield* unavailable();
			});

			const preview = Effect.fn("Publishing.preview")(function* (viewer: Viewer, draft: PageDraft) {
				yield* enabled;
				const byline = bylineOf(viewer.user, draft);
				const sections = yield* resolver.resolve(viewer, draft.sections, { describe: true });
				const content: PreviewContent = {
					byline,
					title: draft.title,
					accent: draft.accent,
					cover: draft.cover ?? null,
					...text("introduction", draft.introduction),
					sections: sections.map(previewSection),
				};
				return {
					content,
					requiresPro: needsPro(draft),
					digest: pageDigest(draft, byline, sections),
					sections: sections.map(({ preview: described }) => described),
				} satisfies SharePreview;
			});

			const save = (owner: UserId, input: typeof SavePage.Type) =>
				Effect.andThen(enabled, saveDraft(owner, input));

			/** Without Pro, one page is shared at a time, through its own link. */
			const checkCommunity = Effect.fnUntraced(function* (owner: UserId, current: StoredPage) {
				if (needsPro(current.draft) || current.audience === "public") {
					return yield* sharingError("pro");
				}
				const others = (yield* repo.list(owner)).some(
					({ id, audience }) => id !== current.id && audience !== "private",
				);
				return yield* others ? Effect.fail(sharingError("limit")) : Effect.void;
			});

			const publish = Effect.fn("Publishing.publish")(function* (
				viewer: Viewer,
				{ digest, revision, page: id }: typeof PublishPage.Type,
			) {
				yield* enabled;
				const { user } = viewer;
				const pro = yield* entitlements.has("pro");
				const current = yield* owned(user.id, id);
				const { draft } = current;
				if (current.revision !== revision) {
					return yield* sharingError("stale");
				}
				if (draft.title === "") {
					return yield* sharingError("title");
				}
				if (!pro) {
					yield* checkCommunity(user.id, current);
				}
				const byline = bylineOf(user, draft);
				const sections = yield* resolver.resolve(viewer, draft.sections, { describe: false });
				if (pageDigest(draft, byline, sections) !== digest) {
					return yield* sharingError("changed");
				}
				if (!sections.some(hasContent)) {
					return yield* sharingError("empty");
				}
				const cover = draft.cover && { image: draft.cover, size: "wide" as const };
				const progress = yield* editions.encode(user.id, id, cover, sections, ENCODING_BUDGET_MS);
				if (progress.done < progress.total) {
					return { ...progress, state: "preparing" } satisfies PublishProgress;
				}
				const edition = generateOpaqueTicket();
				const link = generateOpaqueTicket();
				const { stored: credentials } = yield* newCredentials(user.id, id, link);
				const refreshAt = DateTime.toDateUtc(DateTime.add(yield* DateTime.now, { minutes: 5 }));
				yield* write(
					user.id,
					Effect.gen(function* () {
						const latest = yield* owned(user.id, id);
						if (latest.revision !== revision) {
							return yield* sharingError("stale");
						}
						if (!pro) {
							yield* checkCommunity(user.id, latest);
						}
						const kept = yield* editions.keys(id);
						const images = yield* editions.encoded(id);
						const written = sections.map((section) => {
							const sectionId = generateOpaqueTicket();
							return { section, sectionId, rows: publishedRows(sectionId, section, kept, images) };
						});
						const rows = written.flatMap((entry) => entry.rows);
						const stored = ({ section, sectionId }: (typeof written)[number], position: number) => {
							const { kind, rule, chart, period, source, columns, digest: content } = section;
							const updates = sectionKeepsUpdated(source);
							return {
								kind,
								source,
								columns,
								position,
								id: sectionId,
								digest: content,
								chart: chart ?? null,
								period: period ?? null,
								rule: updates ? rule : null,
								...entryOf(user.id, source),
								nextRefreshAt: updates ? refreshAt : null,
							};
						};
						yield* editions.checkMemberships(rows);
						yield* repo.replaceEdition(id, edition, {
							rows,
							draft,
							byline,
							community: !pro,
							sections: written.map(stored),
							coverId: cover ? (images.get(imageSource(cover)) ?? null) : null,
						});
						const own = (yield* repo.links(user.id)).some(
							(existing) => existing.page === id && existing.label === null,
						);
						if (!own) {
							yield* repo.addLink({ ...credentials, id: link, pageId: id });
						}
						return yield* applications.offerSharedPages(user.id);
					}),
				);
				return { state: "published" } satisfies PublishProgress;
			});

			const audience = Effect.fn("Publishing.audience")(function* (
				owner: UserId,
				change: typeof AudienceChange.Type,
			) {
				if (change.audience !== "private") {
					yield* enabled;
				}
				if (change.audience === "public") {
					yield* proOnly;
				}
				yield* write(
					owner,
					Effect.gen(function* () {
						const current = yield* owned(owner, change.page);
						if (change.audience === "private") {
							return yield* repo.withdraw(change.page);
						}
						if (!current.published) {
							return yield* unavailable();
						}
						if (change.audience === "link") {
							return yield* repo.linkOnly(change.page);
						}
						const taken = !(yield* repo.makePublic(
							owner,
							change.page,
							change.address,
							current.publicKey ?? generateOpaqueTicket(),
						));
						return yield* taken ? Effect.fail(sharingError("address")) : Effect.void;
					}),
				);
			});

			const ownedLink = Effect.fnUntraced(function* (
				owner: UserId,
				reference: typeof LinkReference.Type,
			) {
				yield* owned(owner, reference.page);
				const found = yield* repo.findLink(reference.page, reference.link);
				return found ?? (yield* unavailable());
			});

			const link = Effect.fn("Publishing.link")(function* (
				owner: UserId,
				reference: typeof LinkReference.Type,
			) {
				const found = yield* ownedLink(owner, reference);
				const token = yield* (yield* keys.load)
					.decryptWithSubkey(
						LINK_PURPOSE,
						found.secret,
						linkContext(owner, reference.page, reference.link),
					)
					.pipe(Effect.mapError(unavailable));
				return sha256Hex(token) === found.linkHash
					? linkUrl(reference.page, token)
					: yield* unavailable();
			});

			const addLink = Effect.fn("Publishing.addLink")(function* (
				owner: UserId,
				{ label, page: id, expiresAt }: typeof NewLink.Type,
			) {
				yield* enabled;
				yield* proOnly;
				const expiry = expiresAt ? DateTime.toDateUtc(DateTime.makeUnsafe(expiresAt)) : null;
				if (expiry && expiry.getTime() <= (yield* Clock.currentTimeMillis)) {
					return yield* sharingError("expiry");
				}
				const linkId = generateOpaqueTicket();
				const { token, stored } = yield* newCredentials(owner, id, linkId);
				yield* write(
					owner,
					Effect.gen(function* () {
						const { audience: current } = yield* owned(owner, id);
						if (current === "private") {
							return yield* unavailable();
						}
						return yield* repo.addLink({
							...stored,
							label,
							id: linkId,
							pageId: id,
							expiresAt: expiry,
						});
					}),
				);
				return linkUrl(id, token);
			});

			const resetLink = Effect.fn("Publishing.resetLink")(function* (
				owner: UserId,
				reference: typeof LinkReference.Type,
			) {
				const { token, stored } = yield* newCredentials(owner, reference.page, reference.link);
				yield* write(
					owner,
					Effect.andThen(ownedLink(owner, reference), repo.replaceLink(reference.link, stored)),
				);
				return linkUrl(reference.page, token);
			});

			const removeLink = (owner: UserId, reference: typeof LinkReference.Type) =>
				write(
					owner,
					Effect.andThen(
						ownedLink(owner, reference),
						Effect.asVoid(repo.removeLink(reference.page, reference.link)),
					),
				);

			const duplicate = Effect.fn("Publishing.duplicate")(function* (owner: UserId, id: string) {
				const { draft } = yield* owned(owner, id);
				return yield* save(owner, { draft });
			});

			const remove = (owner: UserId, id: string) =>
				write(owner, Effect.asVoid(repo.remove(owner, id)));

			const exchange = Effect.fn("Publishing.exchange")(function* (
				input: typeof VisitorAccess.Type,
				clientAddress: string,
			) {
				yield* enabled;
				const opened = yield* values.count(
					`share-rate:${sha256Hex(clientAddress)}`,
					Duration.minutes(1),
				);
				const hash = sha256Hex(input.token);
				if (opened > EXCHANGES_PER_MINUTE || !(yield* repo.exchange(input.page, hash))) {
					return yield* unavailable();
				}
				return { page: input.page, token: (yield* grants.create({ hash, id: input.page })).ticket };
			});

			const publicPage = Effect.fnUntraced(function* (path: string, embed: boolean) {
				yield* enabled;
				const found = yield* repo.resolvePublic(path, embed);
				return found?.key && found.address
					? { id: found.id, key: found.key, title: found.title, indexed: found.address.indexed }
					: yield* unavailable();
			});

			/** What the server writes into a public page before the app loads. */
			const metadata = Effect.fn("Publishing.metadata")(function* (path: string, embed: boolean) {
				const { title, indexed } = yield* publicPage(path, embed);
				return { title, indexed };
			});

			const visit = Effect.fn("Publishing.visit")(function* (input: typeof PublicVisit.Type) {
				const { id, key } = yield* publicPage(input.path, input.embed);
				yield* repo.touch(id);
				return { page: id, token: (yield* grants.create({ id, hash: key })).ticket };
			});

			const granted = Effect.fnUntraced(function* (input: typeof VisitorAccess.Type) {
				yield* enabled;
				const {
					value: { id, hash },
				} = yield* grants.read(input.token);
				return id === input.page ? hash : yield* unavailable();
			});

			type StoredRow = Effect.Success<ReturnType<typeof repo.readRow>>[number];
			const visitorItem = ({ key, name, part, image, values: shown }: StoredRow) => ({
				key,
				name,
				image,
				values: shown,
				...(part === null ? {} : { part }),
			});
			const visitorPage = (rows: readonly StoredRow[], limit: number) => ({
				items: rows.slice(0, limit).map(visitorItem),
				next: rows.length > limit ? (rows[limit - 1]?.key ?? null) : null,
			});

			const read = Effect.fn("Publishing.read")(function* (input: typeof VisitorAccess.Type) {
				const hash = yield* granted(input);
				const edition = yield* repo.readEdition(input.page, hash);
				if (!edition) {
					return yield* unavailable();
				}
				const { draft, cover, byline } = edition;
				const stored = yield* repo.readSections(edition.id);
				const limit = stored.length > LONG_PAGE_SECTIONS ? VISITOR_ROWS_LONG_PAGE : VISITOR_ROWS;
				const sections = yield* Effect.forEach(
					stored,
					Effect.fnUntraced(function* ({ id, kind, chart, period, source, columns }) {
						const whole = kind !== "list";
						const rows =
							kind === "text" || kind === "link"
								? []
								: yield* repo.readRows(input.page, hash, id, whole ? {} : { limit: limit + 1 });
						return {
							...ownWords(source),
							id,
							kind,
							columns,
							...(chart ? { chart } : {}),
							...(period ? { period } : {}),
							...visitorPage(rows, whole ? rows.length : limit),
						};
					}),
				);
				return {
					cover,
					byline,
					title: draft.title,
					accent: draft.accent,
					...text("introduction", draft.introduction),
					sections: sections.filter(
						({ kind, items }) => kind === "text" || kind === "link" || items.length > 0,
					),
				} satisfies PublishedContent;
			});

			const rows = Effect.fn("Publishing.rows")(function* (input: VisitorRows) {
				const hash = yield* granted(input);
				if ("item" in input) {
					const [found] = yield* repo.readRow(input.page, hash, input.item);
					return found
						? { next: null, section: found.section, items: [visitorItem(found)] }
						: yield* unavailable();
				}
				const { after, section } = input;
				const found = yield* repo.readRows(input.page, hash, section, {
					after,
					limit: VISITOR_ROWS + 1,
				});
				return { section, ...visitorPage(found, VISITOR_ROWS) };
			});

			return {
				page,
				link,
				read,
				rows,
				save,
				pages,
				visit,
				remove,
				addLink,
				preview,
				publish,
				audience,
				exchange,
				metadata,
				duplicate,
				resetLink,
				removeLink,
				sources: (viewer: Viewer) => Effect.andThen(enabled, sources.sources(viewer)),
				start: (viewer: Viewer, request: Parameters<typeof sources.start>[1]) =>
					Effect.andThen(enabled, sources.start(viewer, request)),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
