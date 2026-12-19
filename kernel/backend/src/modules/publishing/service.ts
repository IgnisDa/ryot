import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import {
	type Dataset,
	hasAutomaticSections,
	manualSharing,
	type NewLink,
	type PublicAddress,
	type PublicVisit,
	type PublishedItem,
	type ShareRequest,
	SharingError,
	type VisitorAccess,
	type VisitorRead,
} from "@ryot-io/contract/modules/publishing/schemas";
import type { AuthorizationContext } from "@ryot-io/contract/oauth";
import { UserId } from "@ryot-io/contract/schema/brands";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Clock, Context, DateTime, Effect, Layer, Metric, Schema } from "effect";

import { AccountAdmission } from "#modules/mutations/account-admission";
import { PluginConfigEncryptionKey } from "#modules/plugins/configuration/encryption-key";
import { AppConfig } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";
import { EntitlementService } from "#platform/entitlements";
import { generateOpaqueTicket, makeOpaqueTickets } from "#platform/http/opaque-tickets";
import { JobQueue, makeJobKind } from "#platform/jobs/queue";
import { TransientValues } from "#platform/transient-values";

import { PageCapture, stale, unavailable } from "./capture";
import { PublishingRepository } from "./repository";

const publishedItem = (
	request: ShareRequest,
	{ key, name, image, value, detail, format, section }: PublishedItem,
): PublishedItem => {
	const fields = request.sections?.[(section ?? 0) - 1]?.record?.percent
		? { percent: value }
		: { value };
	return { key, name, image, detail, format, section, ...(value === undefined ? {} : fields) };
};
const presentation = (request: ShareRequest, active?: ReadonlySet<string>) => ({
	...(request.intro ? { intro: request.intro } : {}),
	...(request.layout ? { layout: request.layout } : {}),
	...(request.sections?.length
		? {
				sections: request.sections.map(({ body, plot, heading }) => ({
					...(plot && (!active || active.has(plot.revision)) ? { plot: plot.design } : {}),
					heading,
					...(body ? { body } : {}),
				})),
			}
		: {}),
});
const requiresPro = (request: ShareRequest) =>
	[
		request.source.kind === "entry",
		request.source.kind === "page",
		request.automatic,
		request.layout,
		request.intro,
		request.filter,
		request.sections?.length,
	].some(Boolean);
const failedRefreshes = Metric.counter("ryot.publishing.refresh_failures", { incremental: true });
const queueAge = Metric.gauge("ryot.publishing.oldest_due_seconds");
export const PageRefreshJob = makeJobKind("shared-page-refresh", {
	concurrency: 2,
	payload: Schema.Struct({ page: Schema.String }),
});
const purpose = "ryot/shared-page/link";
export class PublishingService extends Context.Service<PublishingService>()(
	"@ryot-io/kernel-backend/modules/publishing/service/PublishingService",
	{
		make: Effect.gen(function* () {
			const repo = yield* PublishingRepository;
			const jobs = yield* JobQueue;
			const db = yield* DatabaseSession;
			const capture = yield* PageCapture;
			const approvedPresentation = Effect.fnUntraced(function* (
				owner: string,
				request: ShareRequest,
			) {
				return presentation(
					request,
					request.sections?.some((part) => part.plot) ? yield* repo.activePlots(owner) : undefined,
				);
			});
			const admission = yield* AccountAdmission.make;
			const keys = yield* PluginConfigEncryptionKey;
			const config = yield* AppConfig;
			const entitlements = yield* EntitlementService;
			const values = yield* TransientValues;
			const grants = makeOpaqueTickets({
				values,
				unavailable,
				ttlSeconds: 3600,
				invalid: unavailable,
				key: (hash) => `share:${hash}`,
				codec: Schema.fromJsonString(Schema.Struct({ id: Schema.String, hash: Schema.String })),
			});
			const enabled = config.server.disablePublications
				? Effect.fail(new SharingError({ reason: kernelMessage("error.publishing.disabled") }))
				: Effect.void;
			const proOnly = entitlements
				.has("pro")
				.pipe(
					Effect.flatMap((pro) =>
						pro
							? Effect.void
							: Effect.fail(new SharingError({ reason: kernelMessage("error.publishing.pro") })),
					),
				);
			const lock = Effect.fnUntraced(function* (user: CurrentUserValue) {
				yield* db.acquireUserWriteLock(user.id);
				yield* admission.admitAccount(user.id);
			});
			const prepare = Effect.fn("Publishing.prepare")(function* (
				user: CurrentUserValue,
				auth: AuthorizationContext,
				request: ShareRequest,
				partial?: { page: string; title: string; section: number; edition: string },
			) {
				yield* enabled;
				if (
					request.sections?.some(
						(part) =>
							((part.record !== undefined || part.plot !== undefined) && !part.dataset) ||
							part.source?.kind === "entry" ||
							part.source?.kind === "page",
					) ||
					Boolean(request.entry) !== (request.source.kind === "entry")
				) {
					return yield* unavailable();
				}
				if (requiresPro(request)) {
					yield* proOnly;
				}
				if (
					[request, ...(request.sections ?? [])].some(
						(part) => part.automatic && (part.source?.kind !== "collection" || part.filter),
					)
				) {
					return yield* unavailable();
				}
				const before = yield* repo.bySource(user.id, request.source);
				if (partial && (before?.id !== partial.page || before.edition !== partial.edition)) {
					return yield* stale();
				}
				const data = yield* capture.prepare(user, auth, request, partial);
				if (partial && hasAutomaticSections(request)) {
					const previous = yield* repo.prepared(user.id, partial.edition);
					const prior = previous?.e.evidence.split(":");
					const next = data.evidence.split(":");
					if (
						!before?.nextRefreshAt ||
						before.rule !== (yield* repo.rule(user.id)) ||
						[request, ...(request.sections ?? [])].some(
							(part, i) => part.automatic && partial.section !== i && prior?.[i] !== next[i],
						)
					) {
						return yield* stale();
					}
				}
				const preparation = generateOpaqueTicket();
				const pageId = before?.id ?? generateOpaqueTicket();
				const expiresAt = DateTime.toDateUtc(DateTime.add(yield* DateTime.now, { minutes: 15 }));
				yield* db.transaction(
					Effect.gen(function* () {
						yield* lock(user);
						const current = yield* repo.bySource(user.id, request.source);
						if (
							current?.id !== before?.id ||
							current?.edition !== before?.edition ||
							current?.linkHash !== before?.linkHash ||
							current?.preparation !== before?.preparation ||
							(partial && hasAutomaticSections(request) && !current?.nextRefreshAt)
						) {
							return yield* stale();
						}
						if (data.evidence !== (yield* repo.approval(user.id, request))) {
							return yield* stale();
						}
						return yield* repo.stage(
							user.id,
							{
								pageId,
								request,
								expiresAt,
								id: preparation,
								title: data.title,
								evidence: data.evidence,
								count: data.items.length,
							},
							data.items.map((item, ordinal) => ({ ...item, ordinal, editionId: preparation })),
						);
					}),
				);
				return {
					preparation,
					excluded: data.excluded,
					content: {
						...presentation(request),
						title: data.title,
						items: data.items.map((item) => publishedItem(request, item)),
					},
				};
			});
			const link = (id: string, token: string) => ({
				url: `${config.frontendUrl}/s/${id}#${token}`,
			});
			const recover = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				id: string,
				linkId?: string,
			) {
				const owned = yield* repo.find(user.id, id);
				if (!owned) {
					return yield* unavailable();
				}
				const p = linkId ? yield* repo.getLink(id, linkId) : owned;
				if (!p?.secret || !p.linkHash) {
					return yield* unavailable();
				}
				const token = yield* (yield* keys.load)
					.decryptWithSubkey(purpose, p.secret, {
						userId: user.id,
						id: linkId ? `${id}/${linkId}` : id,
					})
					.pipe(Effect.mapError(unavailable));
				if (sha256Hex(token) !== p.linkHash) {
					return yield* unavailable();
				}
				return link(id, token);
			});
			const addLink = Effect.fn("Publishing.addLink")(function* (
				user: CurrentUserValue,
				input: typeof NewLink.Type,
			) {
				yield* enabled;
				yield* proOnly;
				const expiresAt = input.expiresAt
					? DateTime.toDateUtc(DateTime.makeUnsafe(input.expiresAt))
					: null;
				if (expiresAt && expiresAt.getTime() <= (yield* Clock.currentTimeMillis)) {
					return yield* stale();
				}
				const id = generateOpaqueTicket(),
					token = generateOpaqueTicket();
				const secret = yield* (yield* keys.load)
					.encryptWithSubkey(purpose, token, { userId: user.id, id: `${input.page}/${id}` })
					.pipe(Effect.mapError(unavailable));
				return yield* db.transaction(
					Effect.gen(function* () {
						yield* lock(user);
						const current = (yield* repo.list(user.id)).find((v) => v.page === input.page);
						if (!current?.active) {
							return yield* unavailable();
						}
						yield* repo.createLink({
							id,
							secret,
							expiresAt,
							label: input.label,
							pageId: input.page,
							linkHash: sha256Hex(token),
						});
						return link(input.page, token);
					}),
				);
			});
			const address = Effect.fn("Publishing.address")(function* (
				user: CurrentUserValue,
				id: string,
				value: null | PublicAddress,
			) {
				if (value) {
					yield* enabled;
					yield* proOnly;
				}
				yield* db.transaction(
					Effect.gen(function* () {
						yield* lock(user);
						if (
							!(yield* repo.changeAddress(
								user.id,
								id,
								value,
								value ? generateOpaqueTicket() : null,
							))
						) {
							return yield* new SharingError({ reason: kernelMessage("error.publishing.address") });
						}
						return yield* Effect.void;
					}),
				);
			});
			const review = Effect.fn("Publishing.review")(function* (
				user: CurrentUserValue,
				auth: AuthorizationContext,
				id: string,
				section?: number,
			) {
				if (section !== undefined) {
					yield* proOnly;
					const current = yield* repo.find(user.id, id);
					if (
						!current?.edition ||
						!(yield* repo.list(user.id)).some((page) => page.page === id && page.active)
					) {
						return yield* unavailable();
					}
					const match = yield* repo.prepared(user.id, current.edition);
					const request = match?.e.request;
					const part = request?.sections?.[section - 1];
					if (
						!match ||
						!request?.sections?.length ||
						(section > 0 && !part?.source && !part?.dataset) ||
						(section === 0 && request.source.kind === "page")
					) {
						return yield* unavailable();
					}
					return yield* prepare(user, auth, request, {
						section,
						page: id,
						title: match.e.title,
						edition: current.edition,
					});
				}
				return yield* db.transaction(
					Effect.gen(function* () {
						yield* lock(user);
						const current = yield* repo.find(user.id, id);
						if (!current?.edition) {
							return yield* unavailable();
						}
						const match = yield* repo.prepared(user.id, current.edition);
						const rows = yield* repo.review(user.id, id);
						if (!match || !rows.length) {
							return yield* unavailable();
						}
						if ((yield* repo.list(user.id)).some((page) => page.page === id && page.active)) {
							return {
								readOnly: true,
								preparation: current.edition,
								excluded: match.e.count - rows.length,
								content: {
									...(yield* approvedPresentation(user.id, match.e.request)),
									title: match.e.title,
									items: rows.map((item) => publishedItem(match.e.request, item)),
								},
							};
						}
						const request = manualSharing(match.e.request);
						const preparation = generateOpaqueTicket();
						const items = Array.from(rows, (item) => ({ ...item, key: generateOpaqueTicket() }));
						yield* repo.stage(
							user.id,
							{
								request,
								pageId: id,
								id: preparation,
								count: items.length,
								title: match.e.title,
								evidence: `stored:${current.edition}`,
								expiresAt: DateTime.toDateUtc(DateTime.add(yield* DateTime.now, { minutes: 15 })),
							},
							items.map((item, ordinal) => ({ ...item, ordinal, editionId: preparation })),
						);
						return {
							preparation,
							excluded: match.e.count - rows.length,
							content: {
								...presentation(request),
								title: match.e.title,
								items: items.map((item) => publishedItem(request, item)),
							},
						};
					}),
				);
			});
			const publish = Effect.fn("Publishing.publish")(function* (
				user: CurrentUserValue,
				id: string,
			) {
				yield* enabled;
				const pro = yield* entitlements.has("pro");
				const encryption = yield* keys.load;
				return yield* db.transaction(
					Effect.gen(function* () {
						yield* lock(user);
						const match = yield* repo.prepared(user.id, id);
						if (!match) {
							return yield* stale();
						}
						const { p, e } = match;
						if (p.edition === id) {
							return yield* recover(user, p.id);
						}
						if (
							p.preparation !== id ||
							!e.expiresAt ||
							e.expiresAt.getTime() <= (yield* Clock.currentTimeMillis) ||
							(e.evidence.startsWith("stored:")
								? e.evidence !== `stored:${p.edition}` ||
									(yield* repo.review(user.id, p.id)).length !== e.count
								: e.evidence !== (yield* repo.approval(user.id, e.request)))
						) {
							return yield* stale();
						}
						if (!pro && requiresPro(e.request)) {
							return yield* new SharingError({ reason: kernelMessage("error.publishing.pro") });
						}
						if (!pro) {
							const active = (yield* repo.list(user.id)).filter((page) => page.active);
							const existing = active.find((page) => page.page === p.id);
							if (
								(!existing && active.length) ||
								(existing &&
									(existing.address ||
										requiresPro(existing.request) ||
										(yield* repo.links(user.id)).some((extra) => extra.page === p.id))) ||
								active.some((page) => page.page !== p.id && page.community)
							) {
								return yield* new SharingError({ reason: kernelMessage("error.publishing.limit") });
							}
						}
						const token = generateOpaqueTicket();
						const secret =
							p.secret ??
							(yield* encryption
								.encryptWithSubkey(purpose, token, { id: p.id, userId: user.id })
								.pipe(Effect.mapError(unavailable)));
						yield* repo.activate(
							user.id,
							p.id,
							id,
							p.linkHash ?? sha256Hex(token),
							secret,
							hasAutomaticSections(e.request),
							!pro,
						);
						return p.secret ? yield* recover(user, p.id) : link(p.id, token);
					}),
				);
			});
			const pages = Effect.fn("Publishing.pages")(function* (user: CurrentUserValue) {
				const links = yield* repo.links(user.id);
				const pro = yield* entitlements.has("pro");
				return (yield* repo.list(user.id)).map(({ request, community: _, ...summary }) =>
					Object.assign({}, request, summary, {
						openedAt: summary.openedAt?.toISOString() ?? null,
						paused: summary.paused || (hasAutomaticSections(request) && !pro),
						links: links
							.filter((l) => l.page === summary.page)
							.map(({ id, label, openedAt, expiresAt }) => ({
								id,
								label,
								openedAt: openedAt?.toISOString() ?? null,
								expiresAt: expiresAt?.toISOString() ?? null,
							})),
					}),
				);
			});
			const withdraw = Effect.fn("Publishing.withdraw")(function* (
				user: CurrentUserValue,
				id: string,
				action: "stop" | "delete" | "revoke" | "remove",
				linkId?: string,
				item?: string,
			) {
				yield* db.transaction(
					Effect.gen(function* () {
						yield* lock(user);
						if (action === "remove") {
							if (!item) {
								return yield* unavailable();
							}
							return yield* repo.remove(user.id, id, item);
						}
						return yield* repo.withdraw(user.id, id, action, linkId);
					}),
				);
			});
			const exchange = Effect.fn("Publishing.exchange")(function* (
				input: typeof VisitorAccess.Type,
				clientAddress: string,
			) {
				yield* enabled;
				const minute = Math.floor((yield* Clock.currentTimeMillis) / 60000);
				for (let i = 0; i < 10; i++) {
					if (
						yield* values.setIfAbsent(
							`share-rate:${sha256Hex(clientAddress)}:${minute}:${i}`,
							"1",
							"1 minute",
						)
					) {
						break;
					}
					if (i === 9) {
						return yield* unavailable();
					}
				}
				const hash = sha256Hex(input.token);
				if (!(yield* repo.exchange(input.page, hash)).length) {
					return yield* unavailable();
				}
				yield* repo.touch(input.page, hash);
				return { page: input.page, token: (yield* grants.create({ hash, id: input.page })).ticket };
			});
			const metadata = Effect.fn("Publishing.metadata")(function* (path: string, embed: boolean) {
				yield* enabled;
				const current = yield* repo.resolvePublic(path, embed);
				if (!current?.key || !current.address) {
					return yield* unavailable();
				}
				return {
					id: current.id,
					key: current.key,
					title: current.title,
					indexed: current.address.indexed,
				};
			});
			const publicPage = Effect.fn("Publishing.publicPage")(function* (
				input: typeof PublicVisit.Type,
			) {
				const { id, key } = yield* metadata(input.path, input.embed);
				return { page: id, token: (yield* grants.create({ id, hash: key })).ticket };
			});
			const refresh = Effect.gen(function* () {
				if (config.server.disablePublications || !(yield* entitlements.has("pro"))) {
					return;
				}
				const due = yield* repo.due();
				yield* Metric.update(queueAge, Math.max(0, ...due.map((job) => job.lag)));
				for (const job of due) {
					yield* jobs.enqueue(
						PageRefreshJob,
						{ page: job.id },
						{ key: job.id, userId: UserId.make(job.owner) },
					);
				}
			});
			const updatePage = Effect.fn("Publishing.updatePage")(function* (
				pageId: string,
				owner?: UserId,
			) {
				if (owner) {
					yield* enabled;
					yield* proOnly;
				} else if (config.server.disablePublications || !(yield* entitlements.has("pro"))) {
					return yield* Effect.void;
				}
				const [job] = yield* repo.due(pageId, owner);
				if (!job) {
					return yield* owner ? Effect.fail(unavailable()) : Effect.void;
				}
				let expected = job.edition;
				return yield* Effect.gen(function* () {
					const user = {
						name: job.name,
						email: job.email,
						image: job.image,
						id: UserId.make(job.owner),
						preferences: job.preferences,
					};
					if (job.rule !== (yield* repo.rule(user.id))) {
						return yield* stale();
					}
					const prior = job.evidence.split(":");
					const next = (yield* repo.approval(user.id, job.request)).split(":");
					let failed = false;
					for (const [section, part] of [job.request, ...(job.request.sections ?? [])].entries()) {
						if (!part.automatic || prior[section] === next[section]) {
							continue;
						}
						const result = yield* Effect.result(
							Effect.gen(function* () {
								const data = yield* capture.prepare(user, undefined, job.request, {
									section,
									page: job.id,
									title: job.title,
								});
								const evidence = data.evidence.split(":")[section];
								if (!evidence) {
									return yield* stale();
								}
								const approved = prior.with(section, evidence);
								return yield* db.transaction(
									Effect.gen(function* () {
										yield* lock(user);
										const current = yield* repo.find(user.id, job.id);
										if (
											!current ||
											!(yield* repo.list(user.id)).some(
												(page) => page.page === job.id && page.active,
											) ||
											current.preparation ||
											current.edition !== expected ||
											!current.nextRefreshAt ||
											current.rule !== (yield* repo.rule(user.id)) ||
											evidence !==
												(yield* repo.approval(user.id, job.request)).split(":")[section] ||
											!(yield* entitlements.has("pro"))
										) {
											return yield* stale();
										}
										const id = generateOpaqueTicket();
										yield* repo.stage(
											user.id,
											{
												id,
												pageId: job.id,
												title: data.title,
												request: job.request,
												count: data.items.length,
												evidence: approved.join(":"),
											},
											Array.from(data.items, (item, ordinal) => ({
												...item,
												ordinal,
												editionId: id,
											})),
										);
										yield* repo.activate(
											user.id,
											job.id,
											id,
											current.linkHash,
											current.secret,
											true,
											false,
										);
										return { id, evidence };
									}),
								);
							}),
						);
						if (result._tag === "Failure") {
							failed = true;
							yield* Metric.update(failedRefreshes, 1);
						} else {
							expected = result.success.id;
							prior[section] = result.success.evidence;
						}
					}
					if (failed || expected === job.edition) {
						yield* repo.reschedule(job.id, expected, failed);
					}
					return yield* Effect.void;
				}).pipe(
					Effect.catchCause(() =>
						repo
							.reschedule(job.id, expected, true)
							.pipe(
								Effect.andThen(Metric.update(failedRefreshes, 1)),
								Effect.andThen(Effect.logWarning("Shared page refresh failed")),
							),
					),
				);
			});
			const read = Effect.fn("Publishing.read")(function* (input: VisitorRead) {
				yield* enabled;
				const {
					value: { id, hash },
				} = yield* grants.read(input.token);
				if (id !== input.page) {
					return yield* unavailable();
				}
				let size = 24;
				let rows = yield* repo.read(input, hash, size + 1);
				const last = rows[size - 1];
				if (
					last &&
					(last.format === "daily" || last.format === "series") &&
					rows[size]?.section === last.section
				) {
					rows = yield* repo.read(input, hash, size + 49);
					while (rows[size]?.section === last.section && size < 72) {
						size++;
					}
				}
				if (!rows[0]) {
					return yield* unavailable();
				}
				return {
					...(yield* approvedPresentation(rows[0].owner, rows[0].request)),
					title: rows[0].title,
					nextSection: rows[size]?.section,
					nextCursor: rows.length > size ? (rows[size - 1]?.cursor ?? null) : null,
					items: rows.slice(0, size).map((item) => publishedItem(item.request, item)),
				};
			});
			return {
				read,
				pages,
				review,
				refresh,
				addLink,
				address,
				prepare,
				publish,
				metadata,
				withdraw,
				exchange,
				updatePage,
				publicPage,
				copy: recover,
				expire: repo.expire,
				dataset: capture.dataset,
				entryOptions: capture.entryOptions,
				records: (user: CurrentUserValue, auth: AuthorizationContext, ref: typeof Dataset.Type) =>
					enabled.pipe(Effect.andThen(proOnly), Effect.andThen(capture.records(user, auth, ref))),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
