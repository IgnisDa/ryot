import { UserId } from "@ryot-io/contract/schema/brands";
import { Context, Effect, Layer, Metric, Schema } from "effect";

import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { AppConfig } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";
import { EntitlementService } from "#platform/entitlements";
import { JobQueue, makeJobKind } from "#platform/jobs/queue";

import { makePageEditions, publishedRows } from "./edition";
import { makePublishingRepository } from "./repository";
import { makePageResolver, type ResolvedSection } from "./resolve";

const failedRefreshes = Metric.counter("ryot.publishing.refresh_failures", { incremental: true });
const queueAge = Metric.gauge("ryot.publishing.oldest_due_seconds");

export const SectionRefreshJob = makeJobKind("shared-section-refresh", {
	concurrency: 2,
	payload: Schema.Struct({ section: Schema.String }),
});

/**
 * Covers and filter controls follow the types currently listed, so only those still in use are
 * compared. Everything else the owner approved must still exist.
 */
const optionalRule = /^(?:cover|control):/;

/** Whether everything the owner approved still means what it did. */
export const followsRule = (
	approved: Readonly<Record<string, string>>,
	current: Readonly<Record<string, string>>,
) =>
	Object.entries(approved).every(([key, hash]) =>
		current[key] === undefined ? optionalRule.test(key) : current[key] === hash,
	);

/** Keeps published sections up to date with the owner's library, one section at a time. */
export class PageRefresh extends Context.Service<PageRefresh>()(
	"@ryot-io/kernel-backend/modules/publishing/refresh/PageRefresh",
	{
		make: Effect.gen(function* () {
			const jobs = yield* JobQueue;
			const config = yield* AppConfig;
			const db = yield* DatabaseSession;
			const resolver = yield* makePageResolver;
			const repo = yield* makePublishingRepository;
			const editions = yield* makePageEditions(repo);
			const entitlements = yield* EntitlementService;
			const admission = yield* makeAccountAdmission;

			const paused = Effect.map(
				entitlements.has("pro"),
				(pro) => config.server.disablePublications || !pro,
			);

			const enqueue = Effect.gen(function* () {
				if (yield* paused) {
					return;
				}
				const due = yield* repo.due;
				yield* Metric.update(queueAge, Math.max(0, ...due.map(({ lag }) => lag)));
				for (const { id, owner } of due) {
					yield* jobs.enqueue(SectionRefreshJob, { section: id }, { key: id, userId: owner });
				}
			});

			const replace = Effect.fnUntraced(function* (
				id: string,
				page: string,
				owner: UserId,
				section: ResolvedSection,
			) {
				yield* editions.encode(owner, page, undefined, [section]);
				yield* db.transaction(
					Effect.gen(function* () {
						yield* db.acquireUserWriteLock(owner);
						yield* admission.admitAccount(owner);
						const rows = publishedRows(
							id,
							section,
							yield* editions.keys(page),
							yield* editions.encoded(page),
						);
						yield* editions.checkMemberships(rows);
						const { kind, chart, digest, period, columns } = section;
						yield* repo.replaceRows(id, page, { kind, chart, digest, period, columns }, rows);
					}),
				);
			});

			const refresh = Effect.fn("PageRefresh.refresh")(function* (id: string) {
				if (yield* paused) {
					return;
				}
				const job = yield* repo.refreshSource(id);
				if (!job?.rule) {
					return;
				}
				const { rule, page, digest, source } = job;
				const owner = UserId.make(job.owner);
				const user = {
					id: owner,
					name: job.name,
					email: job.email,
					image: job.image,
					preferences: job.preferences,
				};
				yield* Effect.gen(function* () {
					const [section] = yield* resolver.resolve({ user, auth: undefined }, [source], {
						describe: false,
					});
					if (!section || ["pro", "missing"].includes(section.preview.state)) {
						yield* repo.reschedule(id, "failed");
						return;
					}
					if (!followsRule(rule, section.rule)) {
						yield* repo.reschedule(id, "stopped");
						return;
					}
					if (section.digest === digest) {
						yield* repo.reschedule(id, "unchanged");
						return;
					}
					yield* replace(id, page, owner, section);
				}).pipe(
					Effect.catchCause((cause) =>
						repo
							.reschedule(id, "failed")
							.pipe(
								Effect.andThen(Metric.update(failedRefreshes, 1)),
								Effect.andThen(Effect.logWarning("Shared page refresh failed", cause)),
							),
					),
				);
			});

			return { enqueue, refresh };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
