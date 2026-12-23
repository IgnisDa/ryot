import type { DbError } from "@ryot-io/contract/errors";
import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import { and, eq, gt, or, type SQL, sql } from "drizzle-orm";
import { Context, Duration, Effect, Layer, Schema } from "effect";

import { broadcastStatement } from "#platform/broadcast";
import { DatabaseSession } from "#platform/db/session";
import { job } from "#schema/tables/jobs";

import type { DeferredCompletion } from "./completion";

export const jobWakeTopic = "job";

export type JobPayloadSchema = Schema.Top & Schema.ConstraintCodec<unknown, unknown>;

export interface JobKind<Payload extends JobPayloadSchema = JobPayloadSchema> {
	readonly name: string;
	readonly payload: Payload;
	readonly concurrency: number;
	readonly maxAttempts: number;
	readonly backoff: Duration.Duration;
}

export const makeJobKind = <Payload extends JobPayloadSchema>(
	name: string,
	options: {
		readonly payload: Payload;
		readonly concurrency?: number;
		readonly maxAttempts?: number;
		readonly backoff?: Duration.Input;
	},
): JobKind<Payload> => ({
	name,
	payload: options.payload,
	concurrency: options.concurrency ?? 1,
	maxAttempts: options.maxAttempts ?? 5,
	backoff: Duration.fromInputUnsafe(options.backoff ?? Duration.seconds(10)),
});

// A job that completes a deferred carries no key, so no other job can stand in for it.
export type EnqueueOptions = EnqueueBaseOptions &
	(
		| { readonly key?: string; readonly completes?: never }
		| { readonly key?: never; readonly completes?: DeferredCompletion }
	);

type EnqueueBaseOptions = {
	readonly id?: string;
	readonly runAt?: Date;
	readonly userId?: string;
	readonly priority?: number;
	readonly retryUntil?: Date;
	readonly maxAttempts?: number;
	readonly backoff?: Duration.Input;
	/** Caps the doubling backoff; one hour unless set. */
	readonly maxBackoff?: Duration.Input;
};

/** The priority of a job that a lane's work queued, for kinds that claim in lane order. */
export const LANE_PRIORITY = { requested: 1, background: 2, interactive: 0 } satisfies Record<
	ExecutionLane,
	number
>;

const DEFAULT_MAX_BACKOFF = Duration.hours(1);

export class JobQueue extends Context.Service<JobQueue>()(
	"@ryot-io/kernel-backend/platform/jobs/queue/JobQueue",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const bringForward = (
				kind: string,
				key: string,
				to: { readonly priority: number; readonly runAt?: SQL | Date },
			) =>
				session.run((db) => {
					const { runAt } = to;
					const waits =
						runAt === undefined ? sql`false` : and(eq(job.attempts, 0), gt(job.runAt, runAt));
					return db
						.update(job)
						.set({
							priority: sql`least(${job.priority}, ${to.priority}::int)`,
							...(runAt === undefined
								? {}
								: { runAt: sql`case when ${waits} then ${runAt} else ${job.runAt} end` }),
						})
						.where(
							and(
								eq(job.kind, kind),
								eq(job.key, key),
								eq(job.status, "queued"),
								or(waits, gt(job.priority, to.priority)),
							),
						);
				});
			// The lock keeps the worker from claiming the job before the caller's transaction commits, when a
			// run would miss the writes this enqueue announces.
			const join = (kind: string, key: string, id: string | undefined) =>
				session.run((db) =>
					db
						.select({ id: job.id })
						.from(job)
						.where(
							or(
								and(eq(job.kind, kind), eq(job.key, key), eq(job.status, "queued")),
								id === undefined ? undefined : eq(job.id, id),
							),
						)
						.for("key share"),
				);
			/** Raises the job queued under the key, if one still is, to at least this priority. */
			const expedite = Effect.fn("JobQueue.expedite")(
				(kind: JobKind, key: string, priority: number) =>
					bringForward(kind.name, key, { priority }).pipe(Effect.asVoid),
			);
			// Joins the caller's transaction, so the job exists exactly when the write that queued it
			// commits, and the notification is delivered at that commit.
			const enqueue = Effect.fn("JobQueue.enqueue")(function* <Payload extends JobPayloadSchema>(
				kind: JobKind<Payload>,
				payload: Payload["Type"],
				options: EnqueueOptions = {},
			): Effect.fn.Return<boolean, DbError | Schema.SchemaError> {
				const encoded = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(kind.payload))(
					payload,
				);
				const insert = session.run((db) =>
					db
						.insert(job)
						.values({
							attempts: 0,
							kind: kind.name,
							status: "queued",
							payload: encoded,
							key: options.key ?? null,
							userId: options.userId ?? null,
							priority: options.priority ?? 0,
							completes: options.completes ?? null,
							id: options.id ?? crypto.randomUUID(),
							retryUntil: options.retryUntil ?? null,
							maxAttempts: options.maxAttempts ?? kind.maxAttempts,
							maxBackoffMs: Duration.toMillis(
								Duration.fromInputUnsafe(options.maxBackoff ?? DEFAULT_MAX_BACKOFF),
							),
							backoffMs: Duration.toMillis(
								options.backoff === undefined
									? kind.backoff
									: Duration.fromInputUnsafe(options.backoff),
							),
							...(options.runAt === undefined ? {} : { runAt: options.runAt }),
						})
						// A queued job under the same key, or one already holding this ID, does the same work.
						.onConflictDoNothing()
						.returning({ id: job.id }),
				);
				const { id, key } = options;
				let inserted = yield* insert;
				if (inserted.length === 0 && key === undefined) {
					return false;
				}
				if (key !== undefined) {
					// The job in the way may be claimed before it is locked; then this one is queued after it.
					while (inserted.length === 0 && (yield* join(kind.name, key, id)).length === 0) {
						inserted = yield* insert;
					}
					if (inserted.length === 0) {
						// A queued job under the same key comes forward to the higher priority and, if it has not
						// run yet, to the earlier time.
						yield* bringForward(kind.name, key, {
							priority: options.priority ?? 0,
							runAt: options.runAt ?? sql`now()`,
						});
					}
				}
				yield* session.run((db) => db.execute(broadcastStatement(jobWakeTopic, kind.name)));
				return inserted.length > 0;
			});
			const pruneFailed = Effect.fn("JobQueue.pruneFailed")(function* (limit: number) {
				yield* session.run((db) =>
					db.execute(
						sql`delete from ${job} where ${job.id} in (
							select ${job.id} from ${job}
							where ${job.status} = 'failed' and ${job.updatedAt} < now() - interval '7 days'
							order by ${job.updatedAt} limit ${limit}
						)`,
					),
				);
			});
			return { enqueue, expedite, pruneFailed };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
