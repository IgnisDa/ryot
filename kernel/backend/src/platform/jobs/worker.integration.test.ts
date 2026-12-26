import { expect } from "bun:test";

import { assert } from "@ryot-io/testing/assert";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Context, DateTime, Deferred, Duration, Effect, Fiber, Layer, Queue, Schema } from "effect";

import { Broadcast } from "#platform/broadcast";
import { DatabaseSession } from "#platform/db/session";
import { job } from "#schema/tables/jobs";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { type DeferredCompletion, DeferredCompletions } from "./completion";
import { type JobKind, JobQueue, LANE_PRIORITY, makeJobKind } from "./queue";
import {
	CurrentJobLane,
	type JobContext,
	JobHandlers,
	JobWorkerLive,
	registerJobHandler,
} from "./worker";

const Payload = Schema.Struct({ value: Schema.String });

type Completed = { readonly error: null | string; readonly target: DeferredCompletion };

class CompletionRecords extends Context.Service<CompletionRecords, Queue.Queue<Completed>>()(
	"@ryot-io/kernel-backend/platform/jobs/worker.integration.test/CompletionRecords",
) {}

const completionsLayer = Layer.effect(
	DeferredCompletions,
	Effect.gen(function* () {
		const records = yield* CompletionRecords;
		return DeferredCompletions.of({
			complete: (target, error) => Queue.offer(records, { error, target }).pipe(Effect.asVoid),
		});
	}),
).pipe(Layer.provideMerge(Layer.effect(CompletionRecords, Queue.unbounded<Completed>())));

const testLayer = Layer.mergeAll(
	JobQueue.layer,
	completionsLayer,
	Layer.effect(Broadcast, Broadcast.make),
).pipe(Layer.provideMerge(isolatedDatabaseLayer("jobs")));

const target = (deferredName: string): DeferredCompletion => ({
	deferredName,
	executionId: "execution",
	workflowName: "workflow",
});

const nextCompletion = Effect.gen(function* () {
	const records = yield* CompletionRecords;
	return yield* Queue.take(records).pipe(Effect.timeout(Duration.seconds(10)));
});

type Run = JobContext & { readonly value: string };

const startWorker = <E>(
	kind: JobKind<typeof Payload>,
	run: (payload: typeof Payload.Type, context: JobContext) => Effect.Effect<void, E>,
	failed?: (payload: typeof Payload.Type, error: string) => Effect.Effect<void>,
) =>
	Layer.build(
		JobWorkerLive.pipe(
			Layer.provide(registerJobHandler(kind, run, failed)),
			Layer.provide(JobHandlers.layer),
		),
	);

const recorder = Effect.map(Queue.unbounded<Run>(), (runs) => ({
	runs,
	record: (payload: typeof Payload.Type, context: JobContext) =>
		Queue.offer(runs, { ...payload, ...context }),
}));

const nextRun = (runs: Queue.Queue<Run>) =>
	Queue.take(runs).pipe(Effect.timeout(Duration.seconds(10)));

const rowsOf = (kind: JobKind<typeof Payload>) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		return yield* session.run((db) => db.select().from(job).where(eq(job.kind, kind.name)));
	});

layer(testLayer, { excludeTestServices: true })((test) => {
	test.effect("runs a job queued inside a transaction once it commits, then deletes it", () =>
		Effect.gen(function* () {
			const kind = makeJobKind("committed", { payload: Payload });
			const session = yield* DatabaseSession;
			const queue = yield* JobQueue;
			const { runs, record } = yield* recorder;
			yield* startWorker(kind, record);

			yield* session.transaction(queue.enqueue(kind, { value: "a" }));

			const run = yield* nextRun(runs);
			expect(run).toMatchObject({ value: "a", attempt: 1 });
			yield* Effect.sleep(Duration.millis(200));
			expect(yield* rowsOf(kind)).toEqual([]);
		}),
	);

	test.effect("carries a NUL character in a job payload", () =>
		Effect.gen(function* () {
			const kind = makeJobKind("nul-payload", { payload: Payload });
			const queue = yield* JobQueue;
			const { runs, record } = yield* recorder;
			yield* startWorker(kind, record);

			yield* queue.enqueue(kind, { value: "a\u0000b" });

			expect((yield* nextRun(runs)).value).toBe("a\u0000b");
		}),
	);

	test.effect("queues a job under an explicit ID once however often it is asked", () =>
		Effect.gen(function* () {
			const kind = makeJobKind("explicit-id", { payload: Payload });
			const queue = yield* JobQueue;

			expect(yield* queue.enqueue(kind, { value: "first" }, { id: "explicit" })).toBe(true);
			expect(yield* queue.enqueue(kind, { value: "again" }, { id: "explicit" })).toBe(false);

			expect((yield* rowsOf(kind)).map((row) => row.payload)).toEqual([{ value: "first" }]);
		}),
	);

	test.effect("raises a queued job to the lane of a later request and runs it in that lane", () =>
		Effect.gen(function* () {
			const kind = makeJobKind("raised", { payload: Payload });
			const queue = yield* JobQueue;
			const lanes = yield* Queue.unbounded<string>();
			const priority = LANE_PRIORITY.background;
			yield* queue.enqueue(kind, { value: "first" }, { priority, key: "first" });
			yield* queue.enqueue(kind, { value: "asked" }, { priority, key: "asked" });
			yield* queue.enqueue(kind, { value: "opened" }, { priority, key: "opened" });

			yield* queue.enqueue(
				kind,
				{ value: "again" },
				{ key: "asked", priority: LANE_PRIORITY.requested },
			);
			yield* queue.expedite(kind, "opened", LANE_PRIORITY.interactive);
			yield* queue.expedite(kind, "opened", LANE_PRIORITY.background);
			yield* queue.expedite(kind, "gone", LANE_PRIORITY.interactive);
			yield* startWorker(kind, ({ value }) =>
				Effect.flatMap(CurrentJobLane, (lane) => Queue.offer(lanes, `${value} ${lane}`)),
			);

			expect(
				yield* Effect.replicateEffect(
					Queue.take(lanes).pipe(Effect.timeout(Duration.seconds(10))),
					3,
				),
			).toEqual(["opened interactive", "asked requested", "first background"]);
		}),
	);

	test.effect("coalesces queued jobs that share a key", () =>
		Effect.gen(function* () {
			const kind = makeJobKind("coalesced", { payload: Payload });
			const queue = yield* JobQueue;

			expect(yield* queue.enqueue(kind, { value: "first" }, { key: "k" })).toBe(true);
			expect(yield* queue.enqueue(kind, { value: "second" }, { key: "k" })).toBe(false);
			expect(yield* queue.enqueue(kind, { value: "other" }, { key: "other" })).toBe(true);

			const rows = yield* rowsOf(kind);
			expect(rows).toHaveLength(2);
			expect(rows.map((row) => row.payload)).toContainEqual({ value: "first" });
			expect(rows.map((row) => row.payload)).toContainEqual({ value: "other" });
		}),
	);

	test.effect(
		"retries a failing job with backoff and keeps it as failed after its last attempt",
		() =>
			Effect.gen(function* () {
				const kind = makeJobKind("failing", {
					maxAttempts: 2,
					payload: Payload,
					backoff: Duration.millis(50),
				});
				const queue = yield* JobQueue;
				const { runs, record } = yield* recorder;
				yield* startWorker(kind, (payload, context) =>
					record(payload, context).pipe(Effect.andThen(Effect.fail("boom"))),
				);

				yield* queue.enqueue(kind, { value: "x" });

				expect((yield* nextRun(runs)).attempt).toBe(1);
				expect((yield* nextRun(runs)).attempt).toBe(2);
				yield* Effect.sleep(Duration.millis(300));
				const [row] = yield* rowsOf(kind);
				assert(row !== undefined);
				expect(row.status).toBe("failed");
				expect(row.attempts).toBe(2);
				expect(row.error).toContain("boom");
				expect(yield* Queue.size(runs)).toBe(0);
			}),
	);

	test.effect("drops a failed job when another is already queued under its key", () =>
		Effect.gen(function* () {
			const kind = makeJobKind("superseded", { payload: Payload, backoff: Duration.millis(50) });
			const queue = yield* JobQueue;
			const { runs, record } = yield* recorder;
			yield* startWorker(kind, (payload, context) =>
				record(payload, context).pipe(
					Effect.andThen(
						payload.value === "first"
							? queue
									.enqueue(kind, { value: "second" }, { key: "same" })
									.pipe(Effect.andThen(Effect.fail("boom")))
							: Effect.void,
					),
				),
			);

			yield* queue.enqueue(kind, { value: "first" }, { key: "same" });

			expect((yield* nextRun(runs)).value).toBe("first");
			expect((yield* nextRun(runs)).value).toBe("second");
			yield* Effect.sleep(Duration.millis(300));
			expect(yield* rowsOf(kind)).toEqual([]);
			expect(yield* Queue.size(runs)).toBe(0);
		}),
	);

	test.effect("reruns a crashed attempt at startup without spending it", () =>
		Effect.gen(function* () {
			const kind = makeJobKind("abandoned", { payload: Payload });
			const session = yield* DatabaseSession;
			yield* session.run((db) =>
				db
					.insert(job)
					.values({
						attempts: 1,
						priority: 0,
						maxAttempts: 1,
						id: "abandoned",
						kind: kind.name,
						backoffMs: 10_000,
						status: "running",
						maxBackoffMs: 3_600_000,
						payload: { value: "y" },
					}),
			);
			const { runs, record } = yield* recorder;
			yield* startWorker(kind, record);

			expect(yield* nextRun(runs)).toEqual({
				value: "y",
				attempt: 1,
				final: true,
				id: "abandoned",
			});
		}),
	);

	test.effect(
		"startup keeps the newer keyed job and fails a job that crashed the backend repeatedly",
		() =>
			Effect.gen(function* () {
				const kind = makeJobKind("startup-settlement", { payload: Payload });
				const session = yield* DatabaseSession;
				const queue = yield* JobQueue;
				yield* session.run((db) =>
					db.insert(job).values([
						{
							priority: 0,
							key: "same",
							attempts: 1,
							maxAttempts: 5,
							kind: kind.name,
							backoffMs: 10_000,
							status: "running",
							maxBackoffMs: 3_600_000,
							payload: { value: "old" },
							id: "superseded-at-startup",
						},
						{
							crashes: 2,
							priority: 0,
							attempts: 1,
							maxAttempts: 1,
							kind: kind.name,
							backoffMs: 10_000,
							status: "running",
							maxBackoffMs: 3_600_000,
							id: "exhausted-at-startup",
							completes: target("exhausted"),
							payload: { value: "exhausted" },
						},
					]),
				);
				yield* queue.enqueue(kind, { value: "new" }, { key: "same" });
				const { runs, record } = yield* recorder;
				const failures: Array<{ readonly value: string; readonly error: string }> = [];
				yield* startWorker(
					kind,
					(payload, context) => record(payload, context).pipe(Effect.andThen(Effect.never)),
					(payload, error) => Effect.sync(() => failures.push({ error, value: payload.value })),
				);
				expect((yield* nextRun(runs)).value).toBe("new");
				expect(failures).toEqual([
					{ value: "exhausted", error: "Interrupted by backend shutdown 3 times" },
				]);
				const rows = yield* rowsOf(kind);
				expect(rows).toHaveLength(2);
				expect(rows.find((row) => row.id === "exhausted-at-startup")).toMatchObject({
					crashes: 3,
					attempts: 0,
					status: "failed",
				});
				expect(yield* nextCompletion).toEqual({
					target: target("exhausted"),
					error: "Interrupted by backend shutdown 3 times",
				});
				expect(yield* Queue.size(runs)).toBe(0);
			}),
	);

	test.effect("graceful shutdown requeues unfinished work without spending an attempt", () =>
		Effect.gen(function* () {
			const kind = makeJobKind("shutdown", { payload: Payload });
			const queue = yield* JobQueue;
			const { runs, record } = yield* recorder;
			yield* queue.enqueue(kind, { value: "unfinished" });
			yield* Effect.scoped(
				Effect.gen(function* () {
					yield* startWorker(kind, (payload, context) =>
						record(payload, context).pipe(Effect.andThen(Effect.never)),
					);
					expect((yield* nextRun(runs)).attempt).toBe(1);
				}),
			);
			expect(yield* rowsOf(kind)).toMatchObject([{ attempts: 0, status: "queued" }]);
			yield* startWorker(kind, record);
			expect((yield* nextRun(runs)).attempt).toBe(1);
		}),
	);

	test.effect("runs no more jobs of a kind at once than its concurrency", () =>
		Effect.gen(function* () {
			const kind = makeJobKind("serial", { concurrency: 1, payload: Payload });
			const queue = yield* JobQueue;
			let active = 0;
			let peak = 0;
			const { runs, record } = yield* recorder;
			yield* startWorker(kind, (payload, context) =>
				Effect.gen(function* () {
					active += 1;
					peak = Math.max(peak, active);
					yield* Effect.sleep(Duration.millis(50));
					active -= 1;
					yield* record(payload, context);
				}),
			);

			yield* queue.enqueue(kind, { value: "1" });
			yield* queue.enqueue(kind, { value: "2" });
			yield* queue.enqueue(kind, { value: "3" });

			yield* nextRun(runs);
			yield* nextRun(runs);
			yield* nextRun(runs);
			expect(peak).toBe(1);
		}),
	);
	test.effect("runs one job per key at a time", () =>
		Effect.gen(function* () {
			const kind = makeJobKind("one-per-key", { concurrency: 2, payload: Payload });
			const queue = yield* JobQueue;
			const release = yield* Deferred.make<void>();
			const { runs, record } = yield* recorder;
			yield* startWorker(kind, (payload, context) =>
				record(payload, context).pipe(
					Effect.andThen(payload.value === "first" ? Deferred.await(release) : Effect.void),
				),
			);

			yield* queue.enqueue(kind, { value: "first" }, { key: "k" });
			expect((yield* nextRun(runs)).value).toBe("first");
			yield* queue.enqueue(kind, { value: "second" }, { key: "k" });
			yield* Effect.sleep(Duration.millis(300));
			expect(yield* Queue.size(runs)).toBe(0);

			yield* Deferred.succeed(release, undefined);
			expect((yield* nextRun(runs)).value).toBe("second");
		}),
	);

	test.effect("keeps a queued job waiting for the uncommitted writes of a second enqueue", () =>
		Effect.gen(function* () {
			const kind = makeJobKind("joined-uncommitted", { payload: Payload });
			const session = yield* DatabaseSession;
			const queue = yield* JobQueue;
			const { runs, record } = yield* recorder;
			yield* queue.enqueue(kind, { value: "first" }, { key: "k" });

			const joined = yield* Deferred.make<void>();
			const commit = yield* Deferred.make<void>();
			const joining = yield* session
				.transaction(
					queue
						.enqueue(kind, { value: "second" }, { key: "k" })
						.pipe(
							Effect.andThen(Deferred.succeed(joined, undefined)),
							Effect.andThen(Deferred.await(commit)),
						),
				)
				.pipe(Effect.forkScoped);
			yield* Deferred.await(joined);
			yield* startWorker(kind, record);
			yield* Effect.sleep(Duration.millis(300));
			expect(yield* Queue.size(runs)).toBe(0);

			yield* Deferred.succeed(commit, undefined);
			yield* Fiber.join(joining);
			expect((yield* nextRun(runs)).value).toBe("first");
		}),
	);

	test.effect("brings a queued keyed job forward to an earlier enqueue's time", () =>
		Effect.gen(function* () {
			const kind = makeJobKind("forward", { payload: Payload });
			const queue = yield* JobQueue;
			const { runs, record } = yield* recorder;
			yield* startWorker(kind, record);

			const later = DateTime.toDate(DateTime.add(yield* DateTime.now, { hours: 1 }));
			expect(yield* queue.enqueue(kind, { value: "later" }, { key: "k", runAt: later })).toBe(true);
			expect(yield* queue.enqueue(kind, { value: "now" }, { key: "k" })).toBe(false);

			expect((yield* nextRun(runs)).value).toBe("later");
		}),
	);

	test.effect("uses a job's own attempts and backoff over its kind's", () =>
		Effect.gen(function* () {
			const kind = makeJobKind("per-job-retry", { payload: Payload, backoff: Duration.hours(1) });
			const queue = yield* JobQueue;
			const { runs, record } = yield* recorder;
			yield* startWorker(kind, (payload, context) =>
				record(payload, context).pipe(Effect.andThen(Effect.fail("boom"))),
			);

			yield* queue.enqueue(kind, { value: "x" }, { maxAttempts: 2, backoff: Duration.millis(20) });

			expect(yield* nextRun(runs)).toMatchObject({ attempt: 1, final: false });
			expect(yield* nextRun(runs)).toMatchObject({ attempt: 2, final: true });
			yield* Effect.sleep(Duration.millis(200));
			expect(yield* rowsOf(kind)).toMatchObject([{ attempts: 2, status: "failed" }]);
		}),
	);

	test.effect("caps a job's doubling backoff at its own maximum", () =>
		Effect.gen(function* () {
			const kind = makeJobKind("max-backoff", { payload: Payload });
			const queue = yield* JobQueue;
			const { runs, record } = yield* recorder;
			yield* startWorker(kind, (payload, context) =>
				record(payload, context).pipe(Effect.andThen(Effect.fail("boom"))),
			);

			yield* queue.enqueue(
				kind,
				{ value: "x" },
				{ maxAttempts: 2, backoff: Duration.hours(1), maxBackoff: Duration.millis(20) },
			);

			expect((yield* nextRun(runs)).attempt).toBe(1);
			expect((yield* nextRun(runs)).attempt).toBe(2);
		}),
	);

	test.effect(
		"stops retrying once the next attempt would fall after the job's retry deadline",
		() =>
			Effect.gen(function* () {
				const kind = makeJobKind("retry-until", { payload: Payload, backoff: Duration.seconds(1) });
				const queue = yield* JobQueue;
				const { runs, record } = yield* recorder;
				yield* startWorker(kind, (payload, context) =>
					record(payload, context).pipe(Effect.andThen(Effect.fail("boom"))),
				);

				yield* queue.enqueue(
					kind,
					{ value: "x" },
					{ retryUntil: DateTime.toDate(DateTime.add(yield* DateTime.now, { milliseconds: 500 })) },
				);

				expect(yield* nextRun(runs)).toMatchObject({ attempt: 1, final: true });
				yield* Effect.sleep(Duration.millis(200));
				expect(yield* rowsOf(kind)).toMatchObject([{ attempts: 1, status: "failed" }]);
			}),
	);
});
