import { UserId } from "@ryot-io/contract/schema/brands";
import { sql } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { DefinitionCatalog } from "#modules/definitions/catalog";
import { EventMutations } from "#modules/events/mutations";
import { publishDerivedDataUpdated } from "#modules/live-updates/publish";
import { lockPluginIngestionShared } from "#modules/plugins/packages/ingestion-fence";
import { registerSandboxJobHandler } from "#modules/scripts/executions/calls";
import { DatabaseSession } from "#platform/db/session";
import { CurrentJobLane, registerJobHandler } from "#platform/jobs/worker";

import { FoldJob, FoldMarks, FoldRebuildJob, FoldRevisionReplayJob } from "./marks";
import { Folds } from "./service";

/**
 * Folds a job's subjects. A job of several subjects that fails queues each subject alone, so one
 * subject's failure stays its own; a job that wrote derived state publishes the refresh hint.
 */
const FoldJobLive = registerSandboxJobHandler(FoldJob, ({ userId, pluginId, entityIds }, job) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const marks = yield* FoldMarks.make;
		const folds = yield* Folds;
		const mutations = yield* EventMutations;
		// Nobody waits for a fold job, however its write was started.
		const lane = (yield* CurrentJobLane) === "background" ? "background" : "requested";
		const fold = mutations.fold({ lane, userId, pluginId, entityIds });
		const subjects = entityIds.map((entityId) => ({ userId, entityId }));
		const written = yield* entityIds.length > 1
			? fold.pipe(
					Effect.catch(() =>
						session
							.transaction(
								Effect.flatMap(marks.route({ subjects, sources: [] }), (resolved) =>
									marks.enqueue(
										resolved.filter(({ declaration }) => declaration.pluginId === pluginId),
										{ lane, size: 1 },
									),
								),
							)
							.pipe(Effect.as(true)),
					),
				)
			: fold.pipe(
					Effect.tapError(() =>
						job.attempt >= FoldJob.maxAttempts
							? session.transaction(folds.failed(userId, pluginId, entityIds)).pipe(Effect.ignore)
							: Effect.void,
					),
				);
		if (written) {
			yield* publishDerivedDataUpdated(userId);
		}
	}),
);

/** A rebuild's last failed attempt marks it failed unless another rebuild of it is queued. */
const FoldRebuildJobLive = registerJobHandler(FoldRebuildJob, (payload, job) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const marks = yield* FoldMarks.make;
		const folds = yield* Folds;
		yield* folds
			.rebuild(payload)
			.pipe(
				Effect.tapError(() =>
					job.attempt >= FoldRebuildJob.maxAttempts
						? session.transaction(marks.failRebuilds(job.id)).pipe(Effect.ignore)
						: Effect.void,
				),
			);
	}),
);

/**
 * Runs the revision replay check of the plugin and of its dependents for each ready installation of
 * the plugin, a page at a time and each user in its own transaction, skipping one that stopped being
 * ready or whose plugin activated another revision since the job started; that activation queues its
 * own job.
 */
const FoldRevisionReplayJobLive = registerJobHandler(FoldRevisionReplayJob, ({ pluginId }) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const marks = yield* FoldMarks.make;
		const [plugin] = yield* session.run((db) =>
			db.execute<{ revisionId: null | string }>(
				sql`select active_revision_id as "revisionId" from plugin
				where id = ${pluginId} and status = 'active'`,
				"objects",
			),
		);
		const revisionId = plugin?.revisionId;
		if (!revisionId) {
			return;
		}
		let after = "";
		for (;;) {
			const page = yield* session.run((db) =>
				db.execute<{ id: string; userId: string }>(
					sql`select id, user_id as "userId" from plugin_installation
					where plugin_id = ${pluginId} and health = 'ready' and uninstalled_at is null and id > ${after}
					order by id limit 100`,
					"objects",
				),
			);
			for (const installation of page) {
				const userId = UserId.make(installation.userId);
				yield* session.transaction(
					Effect.gen(function* () {
						yield* lockPluginIngestionShared(session, [userId]);
						const [current] = yield* session.run((db) =>
							db.execute(
								sql`select 1 from plugin_installation i join plugin p on p.id = i.plugin_id
								where i.id = ${installation.id} and i.health = 'ready' and i.uninstalled_at is null
									and p.status = 'active' and p.active_revision_id = ${revisionId}`,
								"objects",
							),
						);
						if (current) {
							yield* marks.queueRevisionReplay({ userId, pluginId });
						}
					}),
				);
			}
			const last = page.at(-1);
			if (page.length < 100 || last === undefined) {
				return;
			}
			after = last.id;
		}
	}),
);

export const FoldJobsLive = Layer.mergeAll(
	FoldJobLive,
	FoldRebuildJobLive,
	FoldRevisionReplayJobLive,
).pipe(Layer.provide(DefinitionCatalog.layer));
