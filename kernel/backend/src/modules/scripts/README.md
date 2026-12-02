# Scripts

`ScriptExecutionWorkflow` owns code/configuration pins and execution lifetime. Plugin workflows resume
from their explicit saved checkpoint. An unfinished bounded step retains private call results so a
wait or process interruption can resume safely in a fresh isolate.
[Sandbox isolation, files, and limits](../../../../sandbox/README.md) belong to `kernel/sandbox`.

## Build And Execution

Plugin ingestion validates precompiled JavaScript and hashes without compiler workers or
source-provenance proof. Authoring builds compile `.sandbox.ts`; `tooling/kernel-scripts.ts`
generates source-zero kernel scripts. Root scripts pin before execution; children resolve from the
exact pinned plugin revision when first observed and retain that target for their durable step.

Kernel scripts are one sandbox package rooted at `src/modules/definitions/kernel-scripts`, with
entries registered in `builtin-scripts.ts`. Its catalog is the kernel's English catalog from
`@ryot-app/kernel-messages`: `tooling/kernel-script-messages.ts` writes the reserved
`shared/messages.generated.ts` with `catalogMessagesModule` for editors and type checks, and
`tooling/kernel-scripts.ts` passes the same catalog to the compiler, which regenerates that module.
Scripts build messages with its `catalogMessage`, and the kernel stamps the `kernel` namespace on
them. The package `build` script runs both, and Turbo runs it after the kernel catalog build; the
module is git-ignored.

Every run verifies compiled SHA-256 and package identity across manifest, plugin row, and authority
projection, and resolves persisted authority once, when it reserves admission; that outcome covers every host call
of the run, inline durable settlement included. Durable host calls dispatched outside the run resolve it again.
The run's host calls also share one `RunUserPlugins` snapshot of its user's installed plugins, read on first use;
SQL, including RyotQL statements and the import, integration, sandbox provider, and saved-view catalogs,
reads the committed `user_plugin` table and catalog views instead.
Like the job reference, it is provided around each bound host call, because host calls reach the
catalog through RyotQL, the plugin runtime resolver and message catalogs, which HTTP shares; writes
share their readings through their write scope instead (see [change sets](../changes/README.md#locks-and-identities)).
A revocation or installation change applies from the next run. Historical pins preserve code/config/definitions,
not expired authority: fresh runs still enforce current account and installation access.
A plugin pin carries the revision's identity and a digest of its script hashes, so a revision that
lost scripts no longer matches; the revision's scripts and schema scope are read by revision ID.
System authority requires verified kernel/system ownership; user plugins execute as their owner.
Kernel children preserve the caller's lifecycle principal, not unrestricted kernel write authority.
The bounded compiled-module cache stores code/format only; failed loads and authority are not cached.

## Invocation Context And Replay

Automation input contains trusted IDs, hook/causation/time/user metadata, and the pinned script's
projection of immutable trigger evidence. Configuration is read through `getPluginConfig`, never
copied into input. Mutation projections select snapshot properties and update comparisons; policy
projections see earlier validated patches in hook order. Current-state RyotQL cannot recover omitted
trigger-time data. Missing, incompatible, non-JSON, oversized, or invalid input fails closed before
execution. Invocation bounds include trusted fields after projection, independently of batch item
chunking. Author-facing projection shapes are in the
[plugin authoring reference](../../../../../apps/docs/src/content/docs/plugins/reference/lifecycle-hooks.md#input-projections).

An unrecorded mutable call ends the current invocation unless it settles inline. The workflow
dispatches it through its owner, journals typed results, and replays. Recorded calls reuse results.
Successfully completed ending requests also persist validated results and targets in deferred slots
keyed by parent execution/request index. Replay validates the envelope and identity before reuse.
This preserves completed members of partially settled batches; journal appends remain ordered.
A failed envelope carries the escaped error's boundary reason as `data`, which reaches the run error.
The `operation-rejected` reason marks a deliberate operation refusal: the guest runner keeps it,
`OperationsService` answers it with HTTP 422 `PluginOperationRejected` carrying a message reason while every
other operation failure stays HTTP 502 `PluginInvocationError`, an automation run records it as a
`business-failure` under the code `operation-rejected`, and workflow classification is unchanged. A
`changes-conflict` reason carries the conflict code of a stale baseline the script found while
reading; `OperationsService` answers it as the commit of stale changes is answered.

Plugin workflow activations load their current checkpoint. A checkpoint commit stores the next
revision and discards the completed scope's activities and deferreds atomically. In-memory caches and
journal projections are discarded after the commit. A persisted final output prevents rerunning the
last step if the process stops while releasing its execution references. All steps retain the same
input, code/configuration pin, start time, artifact owner, and cancellation owner.

The current step's private call driver runs from the start on each activation. A step whose first replay attempt has a
stored success without recovery state to clear reuses that result: the body neither projects its
journal nor offers the replay to the queue again. Other steps take the queue path: the body queues
one replay job for the step on its lane, keyed by the step so a re-activation does not queue it twice,
and waits on a durable deferred that the job completes. Each process runs as many replays as
`sandbox.workerConcurrency`, of which at most half are background. The job clears recovery state after
the result is stored. A step's script logs and replay metric are recorded once,
by the activation that first observes its result, usually the one resumed when the result arrives;
the metric's duration is the run's own.

Dispatch uses the original workflow owner so cancellation remains attached. Failure, interruption,
suspension, and defects do not complete a slot. Delayed completions or concurrent misses may repeat
idempotent dispatch: durable ownership is not a single-flight guarantee.

### Script calls

`ScriptCalls` is the one executor for scripts that run once: operations, policies, folds, after-hook
attempts, and bootstrap scripts. It runs a pinned script on the plain host, with no workflow, journal,
durable host, or workflow reference, and never inside a database transaction.
`ScriptExecutionWorkflow` remains only for plugin workflows with steps, HTTP parking, and workflow
children. Every host read declares a result bound that its producer enforces (see the
[sandbox limits](../../../../sandbox/README.md#limits)), so the plain host serves all of them; only
service-dispatched capabilities are unavailable to it.

A call takes one sandbox lease and releases it before returning; it waits in the admission queue, and
a full queue fails the call as `resource-unavailable`, which is never retried. No caller holds a lease
while waiting for another, so callers that nest phases (a policy, then the commit and its folds) never
deadlock on admission. A host call never starts a script: the plain host binds only capabilities that
start no run. Boot provides `ScriptCalls` to the runtime only; the migration graph builds nothing that
calls scripts.

### Journal projection

PostgreSQL workflow persistence is authoritative; `sandbox_journal_entry` is a reconstructible,
append-only projection of it. Each row holds one entry's body and its pin (encoded length, chunk
count, SHA-256). Append accepts identical existing entries but rejects divergent ones without writing.
Entries are pruned 24 hours after they are written.

Admission pins metadata for the enqueued journal length and ignores later entries without decoding
the prefix. Each permitted chunk read rechecks pinned metadata/length and retains its permit through
cancellation. The isolate reassembles entries in external memory, validates schema/index, and must
report the same journal length. Bounds are in the
[runtime limits](../../../../sandbox/README.md#limits).

Missing projections fail with `SandboxProjectionMissing`; changed/unreadable projections fail as
infrastructure faults. A read fault overrides script outcome and cannot be caught by the script.
The workflow reconstructs the full projection from persistence and retries under the next step ID,
at most twice before `resource-unavailable`; replay outcome metrics label projection loss `missing`.

### Inline durable calls

A replay batch includes requests registered before its first unrecorded call executes. The
execution-scoped gate validates eligible host-call batches, which the sidecar settles over the framed
socket while parking its CPU lease. JS fibers and timers freeze. Host calls retain typed outcomes. Grant-carrying executions may settle inline. HTTP admission can settle matched
hops, redirects, and short 429 delays without child workflows.

Backend-only `pendingInline` metadata retains completed members and HTTP continuation, never exposing
them through script input. Identity and byte bounds are validated; continuation reuses completed
slots and a reserved HTTP slot. The sidecar
extends its local journal, and the parent validates request identities/argument hashes before
persisting returned entries ahead of the ending request.

HTTP continuation carries one prepared current hop, including its redirect index, normalized request,
and TLS option. Admission and network attempts consume that same hop; a redirect replaces it as a
whole. `Admitting` retains any prior 429 result, `ApplyingRateLimitBlock` requires that result and its
declaration/delay, and `WaitingForRateLimitBlock` retains the acknowledged deadline and result. Resuming
an acknowledged block waits only its remaining time, without sending its response or applying it again.
Drain or reset retained executions when replacing this private continuation shape.

Inline admission waits share a 1,000 ms allowance per replay and a 1,000 ms per-wait threshold.
Allowance is reserved before waiting and unused cancelled time is refunded by monotonic clock.
Longer/exhausted waits defer. A batch also defers when journal indexes diverge, bytes/results or
continuations cannot fit, its lane cannot reserve the whole batch within 500 ms, or dispatch fails. Declared result
bounds cannot exceed 80 MiB. Settled evidence stays charged at three times encoded size until run
end; deferred calls may already have executed and must tolerate replay. A batch keeps its run's lease and
its lane's pool until its host calls settle, so it offers only activity capabilities, which run no
script. A replay's changes commit in the workflow body after its job has released both, so the
policies and folds of that commit take admission like any other phase, in every budget.

Only validated inline waits pause the script timeout/extend session expiry. Settlement is bounded to
30 seconds per wait and five minutes absolute; HTTP attempts remain eight seconds. The isolate must
be disposed within two seconds before its reservation is refunded.

## Durable Ownership

- PostgreSQL owns execution, completed requests, child/activity results, and terminal output. A
  missing journal projection rebuilds from the workflow journal; identity/argument hashes detect nondeterminism.
- Idempotent service operations run as activities; workflow-owning services compose deterministic
  children. Workflow code uses neither ambient time/randomness nor ordinary host functions.
- `Effect.fail` is expected workflow failure; a throw is an execute-phase defect.
- Each HTTP network attempt is durable, but external mutations remain at-least-once across the
  crash-before-result-persistence window. Inline results persist with the replay queue result.
- Input artifacts remain pinned until completion/cancellation. Generated handles are workflow-scoped;
  TTL is leak cleanup, not normal ownership. Logs/spans/console output are diagnostics, not journal.
- Trusted subjects override input user IDs; relayed ingestion/automation attribution is owner-validated.

## Capabilities

Compiler-derived local metadata constrains every runner, host, durable dispatch, and filesystem grant.
Replay never analyzes current source or borrows child capabilities. Authored identity/kind/projection
fields are validated separately and grant no privileges. Runtime policy combines script kind,
subject, and scope; services enforce domain ownership.

`authorization/` owns principal policy, `SANDBOX_CAPABILITY_REQUIREMENTS` is the exhaustive vocabulary,
and host contracts have exhaustive durable dispatch coverage. New operations extend these owners,
not a source-authored grant list. `scratch`/`artifact-read` are filesystem grants requiring trusted
resources, not host calls.

| Subject              | Capability boundary                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------- |
| Valid subjects       | Diagnostics, HTTP, cache/persistent values, and pinned plugin configuration                 |
| User/user automation | Integration/preference/settings reads, entitlements, managed-asset verification, and RyotQL |
| Pinned system plugin | RyotQL within owned definitions                                                             |
| Own integration run  | Access/invalidation of OAuth fields declared by its current settings schema                 |

User-subject definition reads pin only the caller's own declarations; visible foreign definitions
remain current. Entity, event, and schema reads use RyotQL. Before policies receive
only the [policy-safe surface](../../../../../apps/docs/src/content/docs/plugins/reference/lifecycle-hooks.md#before-hooks).

Hidden unfinished installations may execute only their dispatched initializer under an exact current
installation/activation binding, `installing` health, `isInitialized = false`, account ownership, and
pinned designated script. Ordinary hidden execution is unavailable. Completed initialization is not
repeated; stale activations and quarantine never authorize another initializer.

Configuration reads enforce compiler-derived required/optional allowlists against the pinned revision.
Missing required keys fail, absent optional keys are omitted, and undeclared reads or optional-to-required
promotion are denied. Executable targets/OAuth fields use generated dependency facts; normalized
environment-key collisions reject loading. OAuth invalidation is compare-and-set on current run,
connection, token version, and submitted token.

Cache keys are canonical tuples scoped by execution user, tagged plugin/kernel owner, provider ID or
stable script slug, and authored key. Disposable values additionally pin code/config and reset on
backend restart; persistent values omit revision/config pins. `claimPersistentValue` writes only if
absent and survives restart; `getPersistentValue` neither claims nor extends expiry.

Feature services implement host functions beside their owners; `boot/script-host.ts` assembles the
single host map shared by inline and durable dispatch.

## Script Writes

Host capabilities only read. Every writer returns a [change set](../changes/README.md) and the
kernel commits it through the `ScriptChanges` port (`executions/script-changes.ts`), under the
script's principal and the durable identity of its execution:

- An operation returns `{ output, changes? }`; `OperationsService` runs it through `ScriptCalls`.
- An after hook returns `{ changes? }`; its attempt's finalize commits them (see
  [automations](../automations/README.md)).
- A plugin workflow step returns `{ output, changes? }` or saves `(checkpoint, changes?)`; the
  replay envelope carries `changes`. A script called with `step.activity` runs with `activity: true`
  on its payload and returns `{ output, changes? }`; only `output` reaches the parent's journal, and
  its replay names `output` as the sandbox's harvest root, so scratch files are harvested from it. The
  body commits a step's or activity's changes in the `commit-sandbox-workflow-changes` activity,
  before saving the checkpoint or returning the output, with `commitKeyed` under the step's
  execution ID (`<executionId>-checkpoint-<revision>` for checkpointed workflows). The journaled
  activity result covers replays; the account's idempotency key covers a stop between the commit and
  that result.
- A user bootstrap script receives `{ userId }`, the bootstrapped user's ID, and returns
  `{ changes? }`, usually `entities.ensures`. `runUserBootstrapScript` serves both the system user
  bootstrap and the private installation job: it pins the script, runs it through `ScriptCalls`, and
  commits with `commitKeyed` under `<bootstrap execution ID>-<script content hash>`, so a rerun of the
  same script reuses the commit and a new script version commits its own ensures.

## Global HTTP Admission

Manifest `httpRateLimits` apply deployment-wide. Origins normalize host/default port/IP/trailing dot;
identical declarations coexist and conflicts reject activation. Persisted manifests are authoritative
and policy is reread after every wait. Limits are live across plugin changes, not pinned authority.

Each matched hop reserves the provider's next free slot from one `provider_rate_limit` row keyed by
its declaration: the row's time advances by the declared spacing (`intervalMs / requests`), and the
caller waits until its slot. Waits stay in memory, so waiting adds no journal or replay entries. A
reservation is checkpointed with the inline wait, so a hand-off to the workflow keeps its slot
instead of taking a later one; an admission re-executed without its checkpoint only takes a later
slot. Unmatched hops take no slot. There is no lane or tenant ordering: callers are served in the
order they reserve.

Only matched HTTP 429s retry automatically: delta/date `Retry-After`, or the policy interval when it
is absent or invalid, pushes the provider's row forward (capped at one hour and never shortening a
longer block), then the hop reserves again. Coordination failures back off 1–30 seconds, in memory
during admission and durably elsewhere. Matched calls wait while coordination is unavailable;
proven unmatched calls continue.

Redirects are manual, at most five. 303 and POST 301/302 become bodyless GETs; credential headers are
removed across origins and scripts cannot set Host. Every hop resolves policy before network access;
matched/unresolved hops hand off for admission, including inline settlement. An IP/alias does not
inherit another hostname's declared limit.

All application HTTP, including notifications/OAuth, passes the
`src/platform/egress/address-policy.ts` checks on every hop. Only HTTP(S) and permitted resolved
addresses are allowed. `SERVER_EGRESS_ALLOWED_NETWORKS` may permit private ranges, never unspecified,
link-local, metadata, multicast, 6to4, or Teredo destinations. Connections use a checked address with
the original Host/TLS name, ignore proxy environment, and return redirects for rechecking. Denial is
certain failure with `data.code: "destination-denied"`.

Logs include only bounded
execution/request/hop/origin/stage/timing/status fields, never full URLs, queries, headers, bodies,
credentials, users, tenants, or plugins.

## Failures

Completed failures identify load/input/execute/output phase and sanitized authored source frames.
Returned stacks omit data URLs, dependencies/runner paths, tokens, and execution IDs. Timeout or
unexpected isolate death is a workflow failure. Diagnostic logs are bounded and replay-tagged;
truncation appends `[sandbox logs truncated]`, while oversized final output fails without partial data.
Results include `timing: { totalMs, executionMs }`.

Missing retained artifacts and invalid projections are distinct preparation failures; neither falls
back to full evidence. Normal APIs/persisted workflows use structured kebab-case reasons. Raw
diagnostics belong only to explicit author/admin/test surfaces; unexpected causes stay in logs.

## Liveness And Pruning

The [garbage collector](../garbage-collection/README.md) uses persisted liveness under the ingestion
fence. Current revisions, source-zero scripts, active workflows, and retained automation pins protect
their artifacts. Completion/cancellation releases workflow references. Pruning deletes unreferenced
database rows transactionally, not compiled caches/files.

Pinning a workflow (`SandboxWorkflowPinning.establish`) runs no script: it admits the account,
resolves the exact pin and registers the workflow reference. It joins the caller's active transaction,
so the reference commits or rolls back with the admission that owns it (an import's reserved pins, a
translation request, a provider workflow), and opens its own transaction otherwise. The script runs
later, from the workflow, outside any transaction.

`executeRyotql` accepts canonical `{ source, arguments?, filter?, sort?, pages? }` requests. User
scripts execute in their user/plugin audience; system scripts retain exact plugin/revision authority,
including declared queries from that pin. The backend host performs decoding and authority resolution;
the sandbox continues to own only isolation and its generic host boundary.

## Agent scripts

`agent/` compiles submitted TypeScript with `SandboxCompiler` and executes it as an `agent` subject.
The principal carries the authenticated user and access class; it has no plugin revision, provider
or kernel identity. Only `log`, `span` and `invokeCapability` are available. Compiler-derived
metadata requesting HTTP, queries, files, configuration, cache or other host capabilities is
rejected before execution.

The caller supplies the `invokeCapability` port, bound to its authenticated credential; the
[agent tools](../agent-tools/README.md) registry resolves capabilities, owns write authorization and
dispatches through each capability's owner. Each call receives its host-call index and the key
`<execution ID>:<index>`. A port may fail with `AgentRunSuspended`: the run persists the journal of
settled calls and returns `{ state: "suspended" }` without completing.

Agent execution uses the sandbox host-call deferral and receipt protocol: each unrecorded call ends
the invocation, the backend settles it, appends the receipt to the journal and runs the script again
from the start, replaying recorded results. The journal is persisted after every settled batch with a
length fence, so a concurrent runner cannot fork it. Running the same execution again resumes from
the persisted journal; the start time stays the row's creation time and the compiled content hash
must match the pinned principal. Each run attempt has one sandbox execution timeout, the existing
memory/call/journal limits, bounded diagnostics/logs, and the shared tool-result byte budget.

`AgentScriptRepository` alone writes `agent_script_execution`. It records source, journal, exact
principal and bounded final results, including compiler diagnostics and logs. Completed executions
with the same caller idempotency key replay the retained result; changed inputs or authority
conflict. An unavailable compiler worker is not a result: the run fails with a `resource-unavailable`
`SandboxRunError` and leaves the execution incomplete, so the same request runs once the compiler
recovers. History rows cascade with the user. The kernel-audience `agentScriptExecution` RyotQL table
exposes only that user's history, without the private principal or journal.

The bounded JSON envelope is defined once in the client-safe
`@ryot-app/contract/schema/tool-result` module as `AgentToolResult`. Script history and assistant
conversation tool-result parts share this schema; byte budgeting remains in `platform/tool-result`.
