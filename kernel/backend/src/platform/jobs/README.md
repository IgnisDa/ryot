# Jobs

`JobQueue` (`queue.ts`) and `JobWorkerLive` (`worker.ts`) run background work that needs no durable
replay: each job is one row in `job`, run to completion by one handler call, and deleted when it
succeeds.

## Queueing

A kind is declared with `makeJobKind`: a name, a payload schema, and its concurrency, attempts,
and backoff. `JobQueue.enqueue` inserts the row through `DatabaseSession`, so it joins the caller's
transaction: the job exists exactly when the write that queued it commits. It also sends `pg_notify` on
`ryot_broadcast`, which PostgreSQL delivers at that commit. An enqueue may set its own `maxAttempts`,
`backoff`, `maxBackoff` (one hour by default) and `retryUntil`; the kind's attempts and backoff are the
defaults, and the row keeps the values it was queued with.

A job may carry a key. At most one queued job exists per kind and key, so a second enqueue with the same
key returns `false` and keeps the queued payload. If the queued job has not run yet and the second enqueue
asks for an earlier time, the queued job moves to that time. A second enqueue with a higher priority
raises the queued job to it, and `JobQueue.expedite` does only that. The second enqueue also locks the
queued row until its transaction commits, so the worker, which skips locked rows, runs the job only once it
can read what that transaction wrote. A running job does not block a new queued
one, because the running one may have read its input before the change that queued the next; the queued
one is claimed only once the running one settles, so at most one job per kind and key runs.

A job may instead complete a workflow deferred (`completes: { workflowName, executionId, deferredName }`).
Such a job has no key. When it settles for good, by succeeding or by failing its last attempt, the
worker calls the `DeferredCompletions` port in the transaction that deletes or fails the row. The workflow
engine implements the port: it writes the deferred's exit, with the job's error on failure, and queues the
execution's activation. `awaitJob` in `platform/workflow` is the way a workflow waits on a job.

## Running

Features register a handler per kind with `registerJobHandler`; the worker needs every handler layer
built before it starts. The worker listens on `ryot_broadcast` and checks, per kind, whether a job is due and
when the next one will be. It claims due jobs of each kind up to that kind's concurrency, with
`FOR UPDATE SKIP LOCKED` in priority, `run_at`, ID order. Kinds whose work has an execution lane queue at
its `LANE_PRIORITY`, and `CurrentJobLane` tells their handler the lane the claimed job reached. One backend owns the database; the server
acquires `DatabaseOwner` before starting workers. Without notifications the worker rechecks when
the next delayed job falls due, and at least once a minute.

A claim sets the job `running` and increments `attempts`. It also decides whether the attempt is
final: no attempts are left, or the next one would fall after `retryUntil`. The handler receives that
as `JobContext.final`. A failure of a final attempt fails the job; any other failure requeues it unless
the attempt ran so long that its retry would now fall after `retryUntil`. Every settlement checks the claimed
attempt and status. Database settlement failures retry without running the handler again.

- Success deletes the row.
- A requeued failure runs again after its backoff, doubled per attempt and capped at its `maxBackoff`;
  otherwise the row stays `failed` with the error. The frequent cron deletes failed rows a week after their last attempt.
- Graceful interruption requeues the job without counting the attempt.
- At startup, work left `running` by a crash is requeued without spending its attempt, so a job on its
  last attempt, such as an after hook with one attempt, runs that attempt again. Each job counts its
  crashes; one that was running during three crashes is presumed to be what stops the backend and
  fails, completing its deferred, instead of looping. If a newer job is queued under the same key, it
  supersedes the interrupted job. There is no lease renewal or timer-based reclamation.

- A handler may register a `failed` hook. It runs in the transaction that fails the job for good,
  whether on its last attempt or its third crash.

Handlers run at least once, so they must be idempotent by their own natural keys.
