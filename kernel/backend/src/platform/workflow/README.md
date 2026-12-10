# Workflow engine

`PostgresWorkflowEngine` (`engine.ts`) implements Effect's `WorkflowEngine` on tables owned by
`WorkflowEngineStore` (`engine-store.ts`). Workflow code uses `Workflow`, `Activity`,
`DurableDeferred` and `DurableClock` unchanged. Every workflow is registered through
`implementWorkflow`, which attaches the JSON codecs the engine persists payloads and results with.

## Storage

- `workflow_execution`: one row per execution, with its encoded payload, final result, root and
  parent, status, suspension, and the current explicit checkpoint.
- `workflow_step`: one row per completed activity attempt, deferred completion, or armed durable
  clock. The first write of a key wins.

Encoded values are stored as `json`, which keeps their text: replays compare some results byte for
byte, and `jsonb` would reorder object keys.

Store statements join the session's transaction. The engine runs them outside any caller's
transaction and groups the writes that must commit together, such as a step and the activation it
queues; a job completing a deferred writes it in the job's settling transaction. Every step write and
every child admission locks the tree's root row `FOR KEY SHARE`, which the root's own status updates do
not wait on, and writes nothing once the root has expired; tree expiry takes the root `FOR UPDATE`.

## Execution

The job queue dispatches every run. One `workflow-activation` job kind, keyed by the execution, loads
an execution and its steps, runs it once until it completes or suspends, and returns. At most one
activation per execution runs, and wakes queued while it runs or waits collapse into one more
activation. Every wake is an enqueue:

- `execute` inserts the execution and queues its first activation in one transaction. A caller outside
  a workflow that awaits the result waits for the completion notification; a parent suspends until its
  child's completion queues the parent's activation.
- A deferred completion writes its step and queues the activation in one transaction. A run that
  completes one of its own deferreds without awaiting it queues nothing; it reads the result from its
  cache if it awaits it later.
- A durable clock writes its step. A run that suspends queues its next activation at its earliest unfired
  clock, and an activation fires the clocks due by the database's time before it runs. A wake queued for
  an earlier time moves the queued activation forward, unless that activation is waiting out a failed
  attempt's backoff.
- A run suspended after a failure wakes only on `resume` or an interrupt, which clear the failure and
  queue an activation. A `resume` during the run, or an interrupt recorded before the next activation,
  takes effect even if the run then suspends after a failure. The interrupt is a deferred like any other.
- A child's completion queues its parent's activation, whether or not the child was started detached.

Crash recovery is the job worker's: an activation left running is queued again at startup. An
activation that fails for good, on its last attempt or its third crash, fails its execution as a run
that died does, waking its parent and its waiters. Each run
gets a fresh scope, so replays rebuild finalizers and compensations; a suspended run is abandoned, so
its workflow finalizers do not run. A run that is still going when a deferred completes keeps going and
sees the completion in the next activation. Completion publishes on `WorkflowExecutionNotifications`
for waiters outside the engine.

`awaitCompletion(name, register)` (`await-job.ts`) waits on settled work: unless the named durable
deferred is already recorded, the workflow body hands its target to `register`, which stores it with
the work, and the transaction that settles the work completes it through the `DeferredCompletions`
port. `awaitJob(kind, payload, options)` builds on it: it queues the job with that target as its
`completes`, and awaits the deferred. The job settles it for good on success or after its last attempt, and the workflow fails
with `JobFailed` in the second case. The job's ID must be unique to the wait. `awaitCompletionWithin`
races the deferred against a durable clock armed at the first wait and fails with `CompletionExpired`
when the clock fires first; the race's recorded outcome makes a later completion a no-op. Completing an
execution deletes the clocks it left unfired, so a lost race does not keep its tree from expiring.

Long executions run each chunk of work under `inWorkflowStepScope`, then call `forgetWorkflowSteps` once
something durable lets a replay skip that chunk. The chunk's activities leave storage and memory, so
loading the execution stays bounded by the current chunk. Scopes stop at workflow boundaries.

`WorkflowCheckpoint` reads the checkpoint loaded with the execution, outside the activity journal. Saving a
checkpoint and deleting the completed scope's steps happen in one SQL statement under the tree-expiry
fence. The running engine then drops the same activity and deferred cache entries. Only a scope that
can be skipped from the saved state may be discarded. Checkpoints are cleared with expired execution
data.

## Ownership

One backend process owns the database, enforced before migrations or workers start by
`DatabaseOwner`. Boot registers every workflow before the job worker starts claiming activations. There
are no process leases or heartbeats.

## Accounts

An execution may work for one account, stored on its row (`account.ts`). A caller names it
by providing `WorkflowAdmissionAccount` around `execute`; otherwise a child inherits its parent's.
Admission checks the account in its insert statement: the user row must exist and not be stamped as
retiring, read `FOR SHARE` so a concurrent retirement is seen. A fenced admission dies
with `WorkflowAccountRejected`, since Effect's `execute` has no admission error. `WorkflowAccounts`
binds a running execution admitted without an account to one, and lists an account's active
executions so retirement can interrupt them.
