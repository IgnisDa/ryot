import type { DbError } from "@ryot-io/contract/errors";
import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { sql } from "drizzle-orm";
import {
	Cause,
	Context,
	Duration,
	Effect,
	Exit,
	FiberSet,
	Layer,
	Queue,
	Schedule,
	Schema,
} from "effect";

import { Broadcast } from "#platform/broadcast";
import { DatabaseSession } from "#platform/db/session";
import { job } from "#schema/tables/jobs";

import { type DeferredCompletion, DeferredCompletions } from "./completion";
import { type JobKind, type JobPayloadSchema, jobWakeTopic, LANE_PRIORITY } from "./queue";

/** `final`: a failure of this attempt fails the job for good instead of queueing another. */
export type JobContext = { readonly id: string; readonly final: boolean; readonly attempt: number };

type JobHandler = {
	readonly kind: JobKind;
	readonly failed?: (payload: unknown, error: string) => Effect.Effect<void, DbError>;
	readonly run: (payload: unknown, context: JobContext) => Effect.Effect<void, unknown>;
};

/** The job this fiber runs for, so a write can tell that account retirement removed it. */
export const CurrentJobId = Context.Reference<null | string>(
	"@ryot-io/kernel-backend/platform/jobs/worker/CurrentJobId",
	{ defaultValue: () => null },
);

const laneOfPriority = (priority: number): ExecutionLane => {
	if (priority <= LANE_PRIORITY.interactive) {
		return "interactive";
	}
	return priority <= LANE_PRIORITY.requested ? "requested" : "background";
};

/**
 * The lane of a job whose kind claims in `LANE_PRIORITY` order. It can be ahead of the lane the job was
 * queued in, because a later request for the same work brings it forward.
 */
export const CurrentJobLane = Context.Reference<ExecutionLane>(
	"@ryot-io/kernel-backend/platform/jobs/worker/CurrentJobLane",
	{ defaultValue: () => "background" },
);

export class JobHandlers extends Context.Service<JobHandlers>()(
	"@ryot-io/kernel-backend/platform/jobs/worker/JobHandlers",
	{
		make: Effect.sync(() => {
			const handlers = new Map<string, JobHandler>();
			return {
				get: (kind: string) => handlers.get(kind),
				kinds: () => Array.from(handlers.values(), (handler) => handler.kind),
				register: (handler: JobHandler) =>
					handlers.has(handler.kind.name)
						? Effect.die(new Error(`Job kind ${handler.kind.name} is registered twice`))
						: Effect.sync(() => {
								handlers.set(handler.kind.name, handler);
							}),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

/** `failed` runs in the transaction that fails a job for good, however its last attempt ended. */
export const registerJobHandler = <Payload extends JobPayloadSchema, E, R>(
	kind: JobKind<Payload>,
	run: (payload: Payload["Type"], context: JobContext) => Effect.Effect<void, E, R>,
	failed?: (payload: Payload["Type"], error: string) => Effect.Effect<void, DbError, R>,
) =>
	Layer.effectDiscard(
		Effect.gen(function* () {
			const handlers = yield* JobHandlers;
			const services = yield* Effect.context<R>();
			const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(kind.payload));
			yield* handlers.register({
				kind,
				run: (payload, context) =>
					decode(payload).pipe(
						Effect.flatMap((decoded) => run(decoded, context)),
						Effect.provideContext(services),
					),
				...(failed === undefined
					? {}
					: {
							failed: (payload, error) =>
								decode(payload).pipe(
									Effect.orDie,
									Effect.flatMap((decoded) => failed(decoded, error)),
									Effect.provideContext(services),
								),
						}),
			});
		}),
	);

type KindState = {
	readonly kind: string;
	readonly ready: boolean;
	readonly wait_ms: null | string;
};

type SettledJob = {
	readonly kind: string;
	readonly payload: JsonValue;
	readonly error: null | string;
	readonly status: "failed" | "queued";
	readonly completes: null | DeferredCompletion;
};

type ClaimedJob = {
	readonly id: string;
	readonly final: boolean;
	readonly attempts: number;
	readonly priority: number;
	readonly payload: JsonValue;
	readonly max_attempts: number;
	readonly completes: null | DeferredCompletion;
};

class JobAttemptsExhausted extends Schema.TaggedError<
	JobAttemptsExhausted,
	{ readonly brand: unique symbol }
>()("JobAttemptsExhausted", {}) {}

const IDLE_RECHECK = Duration.minutes(1);
const MAX_CRASHES = 3;

const retryDelay = sql`least(backoff_ms * power(2, attempts - 1), max_backoff_ms) * interval '1 millisecond'`;
const retries = sql`attempts < max_attempts and (retry_until is null or now() + ${retryDelay} <= retry_until)`;

const fenced = (row: ClaimedJob) =>
	sql`${job.id} = ${row.id} and ${job.attempts} = ${row.attempts} and ${job.status} = 'running'`;

const errorText = (cause: Cause.Cause<unknown>) => Cause.pretty(cause).slice(0, 4000);

export const JobWorkerLive = Layer.effectDiscard(
	Effect.gen(function* () {
		const broadcast = yield* Broadcast;
		const session = yield* DatabaseSession;
		const handlers = yield* JobHandlers;
		const wake = yield* Queue.sliding<void>(1);
		const completions = yield* DeferredCompletions;
		const fibers = yield* FiberSet.make<void>();
		const running = new Map<string, number>();
		const signal = Queue.offer(wake, undefined);

		const completeFailed = (rows: ReadonlyArray<SettledJob>) =>
			Effect.forEach(
				rows,
				(row) =>
					Effect.gen(function* () {
						if (row.status !== "failed") {
							return;
						}
						const error = row.error ?? "Job failed";
						if (row.completes !== null) {
							yield* completions.complete(row.completes, error);
						}
						const failed = handlers.get(row.kind)?.failed;
						if (failed !== undefined) {
							yield* failed(row.payload, error);
						}
					}),
				{ discard: true },
			);

		yield* session.transaction(
			Effect.gen(function* () {
				yield* session.run((db) =>
					db.execute(sql`delete from ${job} r where r.status = 'running' and r.key is not null
 and exists (select 1 from ${job} q where q.kind = r.kind and q.key = r.key and q.status = 'queued')`),
				);
				// A crashed attempt is not spent; a job that stopped the backend MAX_CRASHES times fails.
				yield* completeFailed(
					yield* session.run((db) =>
						db.execute<SettledJob>(
							sql`update ${job} set attempts = attempts - 1, crashes = crashes + 1,
 status = case when crashes + 1 >= ${MAX_CRASHES} then 'failed' else 'queued' end,
 error = case when crashes + 1 >= ${MAX_CRASHES} then ${`Interrupted by backend shutdown ${MAX_CRASHES} times`}
 else 'Interrupted by backend shutdown' end, run_at = now(), updated_at = now() where status = 'running'
 returning kind, payload, status, error, completes`,
							"objects",
						),
					),
				);
			}),
		);

		const states = session.run((db) =>
			db.execute<KindState>(
				sql`select kind,
					bool_or(run_at <= now()) as ready,
					ceil(extract(epoch from min(run_at) filter (where run_at > now()) - now()) * 1000)::text as wait_ms
				from ${job} where status = 'queued' group by kind`,
				"objects",
			),
		);

		const claim = (kind: JobKind, limit: number) =>
			session.run((db) =>
				db.execute<ClaimedJob>(
					sql`with next as (
						select id from ${job} q
						where q.kind = ${kind.name}
							and q.status = 'queued' and q.run_at <= now()
							and (q.key is null or not exists (
								select 1 from ${job} r where r.kind = q.kind and r.key = q.key and r.status = 'running'
							))
						order by q.priority, q.run_at, q.id
						limit ${limit}
						for update skip locked
					)
					update ${job} set status = 'running', attempts = ${job.attempts} + 1, error = null,
						updated_at = now()
					from next where ${job.id} = next.id
					returning ${job.id}, ${job.attempts}, ${job.priority}, ${job.payload}, ${job.maxAttempts} as max_attempts,
						${job.completes}, not (${retries}) as final`,
					"objects",
				),
			);

		const remove = (row: ClaimedJob) =>
			session.run((db) =>
				db.execute<Pick<SettledJob, "completes">>(
					sql`delete from ${job} where ${fenced(row)} returning ${job.completes}`,
					"objects",
				),
			);

		// A job settles for good, and completes its deferred, in the transaction that deletes or fails it.
		const settle = (row: ClaimedJob, exit: Exit.Exit<void, unknown>) => {
			if (Exit.isSuccess(exit)) {
				return session.transaction(
					Effect.flatMap(remove(row), (rows) =>
						Effect.forEach(
							rows,
							({ completes }) =>
								completes === null ? Effect.void : completions.complete(completes, null),
							{ discard: true },
						),
					),
				);
			}
			if (Cause.hasInterruptsOnly(exit.cause)) {
				return session
					.run((db) =>
						db.execute(
							sql`update ${job} set status = 'queued', run_at = now(), attempts = ${job.attempts} - 1 where ${fenced(row)}`,
						),
					)
					.pipe(
						Effect.catchIf(
							(failure) => failure.constraint === "job_queued_key_unique",
							() => remove(row),
						),
					);
			}
			const error = errorText(exit.cause);
			// An attempt the claim made final never requeues, so its handler could settle for good; one that ran
			// past its retry deadline does not either.
			const requeue = row.final ? sql`false` : retries;
			return session
				.transaction(
					Effect.flatMap(
						session.run((db) =>
							db.execute<SettledJob>(
								sql`update ${job} set
									status = case when ${requeue} then 'queued' else 'failed' end,
									run_at = case when ${requeue} then now() + ${retryDelay} else run_at end,
									error = ${error}, updated_at = now()
								where ${fenced(row)}
								returning kind, payload, status, error, completes`,
								"objects",
							),
						),
						completeFailed,
					),
				)
				.pipe(
					// A job queued under this key while this one ran does the same work.
					Effect.catchIf(
						(failure) => failure.constraint === "job_queued_key_unique",
						() => remove(row),
					),
				);
		};

		const execute = (handler: JobHandler, row: ClaimedJob) =>
			Effect.gen(function* () {
				const exit = yield* (
					row.attempts > row.max_attempts
						? Effect.fail(new JobAttemptsExhausted({}))
						: handler
								.run(row.payload, { id: row.id, final: row.final, attempt: row.attempts })
								.pipe(
									Effect.provideService(CurrentJobId, row.id),
									Effect.provideService(CurrentJobLane, laneOfPriority(row.priority)),
								)
				).pipe(Effect.exit);
				if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
					yield* Effect.logWarning("job failed", exit.cause).pipe(
						Effect.annotateLogs({ jobId: row.id, attempt: row.attempts, kind: handler.kind.name }),
					);
				}
				yield* settle(row, exit).pipe(
					Effect.tapError((error) => Effect.logWarning("job settlement failed", error)),
					Effect.retry(Schedule.spaced(Duration.seconds(5))),
				);
			}).pipe(
				Effect.onInterrupt(() => settle(row, Exit.interrupt()).pipe(Effect.ignore)),
				Effect.ensuring(
					Effect.sync(() => {
						running.set(handler.kind.name, (running.get(handler.kind.name) ?? 1) - 1);
					}).pipe(Effect.andThen(signal)),
				),
			);

		const round = Effect.gen(function* () {
			let nextWake = Duration.toMillis(IDLE_RECHECK);
			for (const state of yield* states) {
				const handler = handlers.get(state.kind);
				if (handler === undefined) {
					continue;
				}
				if (state.wait_ms !== null) {
					nextWake = Math.min(nextWake, Number(state.wait_ms));
				}
				if (!state.ready) {
					continue;
				}
				const free = handler.kind.concurrency - (running.get(state.kind) ?? 0);
				if (free <= 0) {
					continue;
				}
				for (const row of yield* claim(handler.kind, free)) {
					running.set(state.kind, (running.get(state.kind) ?? 0) + 1);
					yield* FiberSet.run(fibers, execute(handler, row));
				}
			}
			return nextWake;
		});

		const wakeNow = () => Queue.offerUnsafe(wake, undefined);
		yield* broadcast.subscribe(jobWakeTopic, wakeNow);
		yield* broadcast.onReconnect(wakeNow);

		yield* round.pipe(
			Effect.catchCause((cause) =>
				Effect.logWarning("job round failed", cause).pipe(
					Effect.as(Duration.toMillis(Duration.seconds(5))),
				),
			),
			Effect.flatMap((waitMs) =>
				Queue.take(wake).pipe(Effect.timeoutOption(Duration.millis(waitMs))),
			),
			Effect.forever,
			Effect.forkScoped,
		);
	}),
);
