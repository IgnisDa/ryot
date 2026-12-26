# Scripts

`ScriptExecutionWorkflow` owns code/configuration pins and execution lifetime. Plugin workflows resume
from their explicit saved checkpoint. An unfinished bounded step retains private call results so a
wait or process interruption can resume safely in a fresh isolate.
[Sandbox isolation, files, and limits](../../../../sandbox/README.md) belong to `kernel/sandbox`.

## Build And Execution

Private plugin ingestion builds `.sandbox.ts` sources in the server's compiler workers; shipped
system plugins install their archive's precompiled JavaScript after checking its hashes, without
compiler workers. `tooling/kernel-scripts.ts` generates source-zero kernel scripts. Root scripts pin before execution; children resolve from the
exact pinned plugin revision when first observed and retain that target for their durable step.

Kernel scripts are one sandbox package rooted at `src/modules/definitions/kernel-scripts`, with
entries registered in `builtin-scripts.ts`. A kernel workflow's `step.activity` calls resolve among
the kernel scripts. Its catalog is the kernel's English catalog from
`@ryot-io/kernel-messages`: `tooling/kernel-script-messages.ts` writes the reserved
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
revision and discards the completed scope's activities and deferreds atomically. In-memory caches are
discarded after the commit. A persisted final output prevents rerunning the
last step if the process stops while releasing its execution references. All steps retain the same
input, code/configuration pin, start time, artifact owner, and cancellation owner.

The current step's private call driver runs from the start on each activation. Each replay runs
inside the activation: it reserves a sandbox lease on the step's lane, runs over the journal the
execution has recorded so far, and records its outcome as a `workflow_step` deferred, so a later
activation reuses the outcome instead of running the script again. A defect or interruption records
nothing, and the next activation runs the replay again. Sandbox admission decides which run goes
first. Recovery state is cleared once the outcome is recorded. A step's script logs and replay metric
are recorded once, by the activation that first observes its result; the metric's duration is the
run's own.

Dispatch uses the original workflow owner so cancellation remains attached. Failure, interruption,
suspension, and defects do not complete a slot. Delayed completions or concurrent misses may repeat
idempotent dispatch: durable ownership is not a single-flight guarantee.

### Script calls

`ScriptCalls` is the one executor for scripts that run once: operations, policies, folds, after-hook
runs, provider searches and their options, provider artwork, and bootstrap scripts. It runs a pinned script on the plain host, with no workflow, journal,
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

### Journal

`workflow_step` is the only journal. A replay's journal is the step's settled requests and the inline
entries of its earlier replays, all of which the activation already holds; the sandbox receives them
from memory, each entry pinned by encoded length, chunk count and SHA-256 before the run starts. Each
permitted chunk read retains its permit through cancellation. The isolate reassembles entries in
external memory, validates schema/index, and must report the same journal length. Bounds are in the
[runtime limits](../../../../sandbox/README.md#limits).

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
declaration/delay, and `BackingOffTransientFailure` retains the backoff delay; `transientRetry`
counts the retries already spent.
Drain or reset retained executions when replacing this private continuation shape.

Inline admission waits share a 1,000 ms allowance per replay and a 1,000 ms per-wait threshold.
Allowance is reserved before waiting and unused cancelled time is refunded by monotonic clock.
Longer/exhausted waits defer. A batch also defers when journal indexes diverge, bytes/results or
continuations cannot fit, host-call memory cannot take it within 500 ms, or dispatch fails. Declared result
bounds cannot exceed 80 MiB. Settled evidence stays charged at three times encoded size until run
end; deferred calls may already have executed and must tolerate replay. A batch keeps its run's lease and
its host-call memory until its host calls settle, so it offers only activity capabilities, which run no
script. A replay's changes commit in the workflow body after the replay has released both, so the
policies and folds of that commit take admission like any other phase, in every budget.

Only validated inline waits pause the script timeout/extend session expiry. Settlement is bounded to
30 seconds per wait and five minutes absolute; HTTP attempts remain eight seconds. The isolate must
be disposed within two seconds before its reservation is refunded.

## Durable Ownership

- PostgreSQL owns execution, completed requests, child/activity results, replay outcomes, and terminal
  output; identity/argument hashes detect nondeterminism.
- Idempotent service operations run as activities; workflow-owning services compose deterministic
  children. Workflow code uses neither ambient time/randomness nor ordinary host functions.
- `Effect.fail` is expected workflow failure; a throw is an execute-phase defect.
- Each HTTP network attempt is durable, but external mutations remain at-least-once across the
  crash-before-result-persistence window. Inline results persist with the replay's recorded outcome.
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

A user subject with `dryRun` runs its owner's plugin draft build. `DRY_RUN_SANDBOX_CAPABILITIES`
is its allowlist: the policy-safe surface plus HTTP, entitlements, persistent-value reads, OAuth
access tokens, `scratch` and `artifact-read`. Every other capability is bound to a refusal naming
the dry run, so the host offers nothing that stores state or acts elsewhere; a test fails when a host
capability is neither allowlisted nor refused.

User-subject definition reads pin only the caller's own declarations; visible foreign definitions
remain current. A dry run's reads carry `draft` in their `DefinitionReadContext`: the pinned
declarations are readable only while the revision is the owner's workspace build, instead of the
effective installation. Entity, event, and schema reads use RyotQL. Before policies receive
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
  A [dry run](../plugins/README.md#dry-runs) runs one under a `dryRun` principal and calls
  `ScriptChanges.validate` instead of committing. A draft plugin never activated has no
  installation, so dry-run pinning and write checks require the workspace build instead.
- An after hook returns `{ changes? }`; the transaction that settles its run commits them (see
  [automations](../automations/README.md)).
- A plugin workflow step returns `{ output, changes? }` or saves `(checkpoint, changes?)`; the
  replay envelope carries `changes`. An operation called with `step.activity` runs with
  `activity: true` on its payload and returns `{ output, changes? }`; only `output` reaches the parent's journal, and
  its replay names `output` as the sandbox's harvest root, so scratch files are harvested from it. The
  body commits a step's or activity's changes in the `commit-sandbox-workflow-changes` activity,
  before saving the checkpoint or returning the output, with `commitKeyed` under the step's
  execution ID (`<executionId>-checkpoint-<revision>` for checkpointed workflows). The journaled
  activity result covers replays; the account's idempotency key covers a stop between the commit and
  that result.
- A user bootstrap operation receives `{ userId }`, the bootstrapped user's ID, and returns
  `{ output, changes? }`, usually `entities.ensures`. `runUserBootstrapScript` serves both the system user
  bootstrap and the private installation job: it pins the script, runs it through `ScriptCalls`, and
  commits with `commitKeyed` under `<bootstrap execution ID>-<script content hash>`, so a rerun of the
  same script reuses the commit and a new script version commits its own ensures.

## HTTP Origins

A script may send `httpCall` only to an origin its plugin may reach. `ScriptHttpOrigins`
(`host/http-origins.ts`) decides it, and `executeSandboxHttp` asks it before every hop of every call,
redirects included, so the plain host, inline settlement and durable network attempts share the one
check. The check runs outside the request timeout. Other schemes are left to the address policy,
which refuses them.

An origin is allowed when the pinned revision declares it in `httpOrigins` (exactly, or under a
`*.` entry, which stands for one leading label), or when it is the origin of a value of a
`server-url` field the run may use. Those sources are checked in order, stopping at the first match:
the pinned configuration, the admitted input or integration settings of the run's import or
integration run (none when that state is unavailable), and the run user's enabled integrations with
the plugin. Each source is read once per execution and kept for five minutes. Kernel and agent
scripts have no declaration and may call nothing. A dry run's origin must also be allowed, the same
way, by its plugin's active revision under the installation's configuration, so a plugin with no
active revision reaches nothing. The declared origins and the `server-url` field
keys are `PluginNetworkAccess`, stored in the revision's `sandboxAuthority` at ingestion from the
decoded manifest and read through `SandboxRepository`'s revision cache. A refusal is a certain
failure with `data: { code: "origin-not-declared", origin }`; a failure to read a source fails the
call with `external-uncertain`, so the durable dispatcher retries a request that is safe to repeat.

## Global HTTP Admission

Manifest `httpRateLimits` apply deployment-wide. Origins normalize host/default port/IP/trailing dot;
identical declarations coexist and conflicts reject activation. Persisted manifests are authoritative
and policy is reread after every wait. Limits are live across plugin changes, not pinned authority.

Each matched hop reserves the provider's next free slot from one `provider_rate_limit` row keyed by
its declaration: the row's time advances by the declared spacing (`intervalMs / requests`), and the
caller waits until its slot. Waits stay in memory, so waiting adds no journal or replay entries. A
reservation is checkpointed with the inline wait, so a hand-off to the workflow keeps its slot
instead of taking a later one; an admission re-executed without its checkpoint only takes a later
slot. Unmatched hops take no slot. Interactive calls take the next free slot however far off it is;
every other lane takes one only when it is within one spacing, and otherwise sleeps and asks again, so
a backlog keeps at most about one slot ahead of a request someone waits for. There is no tenant
ordering.

`httpCall` follows the same admission, redirect and retry rules on the plain host and in a workflow;
both run the loop in `host/http-dispatcher.ts`. A run on the plain host keeps its sandbox lease while
it waits, so the last request of each call starts within 10 seconds, and a transient failure is
retried only when another whole request also fits in them. A call that needs longer fails with the
response it wanted to retry, or with a rate-limit message when it never got to send, and takes no slot
it could not use.

Matched HTTP 429s retry automatically: delta/date `Retry-After`, or the policy interval when it
is absent or invalid, pushes the provider's row forward (capped at one hour and never shortening a
longer block), then the hop reserves again. Transport failures, timeouts, and 502/503/504 responses
retry up to three times per call when the hop's method is idempotent (GET, HEAD, OPTIONS, PUT,
DELETE) or the script set `idempotent`; `BackingOffTransientFailure` waits `Retry-After` or 1, 2,
then 4 seconds (capped at 30), then the hop is admitted again. An oversized response body is a
certain failure, not an uncertain one. Coordination failures back off 1–30 seconds, in memory
during admission and durably elsewhere. Matched calls wait while coordination is unavailable;
proven unmatched calls continue.

Redirects are manual, at most five. 303 and POST 301/302 become bodyless GETs; credential headers are
removed across origins and scripts cannot set Host. Every hop resolves policy before network access;
matched/unresolved hops hand off for admission, including inline settlement. An IP/alias does not
inherit another hostname's declared limit.

All application HTTP, including notifications/OAuth, passes the
`src/platform/egress/address-policy.ts` checks on every hop. Only HTTP(S) is allowed, and a
hostname connects to its first permitted resolved address; it is denied only when none is permitted. `SERVER_EGRESS_ALLOWED_NETWORKS` may permit private ranges, never unspecified,
link-local, metadata, multicast, 6to4, or Teredo destinations. Connections use a checked address with
the original Host/TLS name, ignore proxy environment, and return redirects for rechecking. Denial is
certain failure with `data.code: "destination-denied"`, or `"destination-unresolved"` when the hostname
has no address.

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
database rows transactionally, not compiled caches/files. Every `ScriptExecutionWorkflow` execution,
children and activities included, has a `workflow` row in the `script_run` history (`assistant` for
model-written code): pinning records
it running, and releasing its reference settles it with its output or error and the logs and timing of
its last replay. Its `output` column is `json`, not `jsonb`, so an output keeps its exact text, a NUL
character included, as the workflow journal's result does. The row expires as it is queued, so it
never extends artifact retention.

Pinning a workflow (`SandboxWorkflowPinning.establish`) runs no script: it admits the account,
resolves the exact pin and registers the workflow reference. It joins the caller's active transaction,
so the reference commits or rolls back with the admission that owns it (an import's reserved pins, a
translation request, a provider workflow), and opens its own transaction otherwise. The script runs
later, from the workflow, outside any transaction.

`executeRyotql` accepts canonical `{ source, arguments?, filter?, sort?, pages? }` requests. User
scripts execute in their user/plugin audience with the access class their subject carries (standard
when no request started the run); system scripts retain exact plugin/revision authority, including
declared queries from that pin. A `query` script's reads bind the clock to its run start, so each
rerun for a continued page reads as its first page did. Computed queries are unavailable to scripts. The backend host performs decoding and authority resolution;
the sandbox continues to own only isolation and its generic host boundary.

## Agent scripts

Model-written code runs as a `ScriptExecutionWorkflow` execution whose payload's `agent` field carries
the source, its compiled JavaScript and metadata, and the caller's opaque `caller` description, in
place of a stored script. The [agent tools](../agent-tools/README.md) compile it before starting the
execution. Its principal is an `agent` subject with the user and access class, no plugin revision,
provider or kernel identity, and the execution ID as its script ID. Only `log`, `span` and
`invokeCapability` are available; compiler-derived metadata requesting any other host capability is
rejected before the execution starts.

The execution replays like any workflow, over its `workflow_step` journal, and records an `assistant`
row in the `script_run` history. While that row is running it is the code's pin: authority accepts
the principal only for a running `assistant` run of the same ID, user, slug and content hash. Each
`invokeCapability` host call is dispatched in the workflow body through the `AgentCapabilityCalls`
port (`host/agent-capabilities.ts`), which the agent tools implement; the code's host-call index
keys each call.

The bounded JSON envelope is defined once in the client-safe
`@ryot-io/contract/schema/tool-result` module as `AgentToolResult`. Agent tool results and assistant
conversation tool-result parts share this schema; byte budgeting remains in `platform/tool-result`.

## Plugin builds

A plugin build declares its manifest by running each compiled module in the sandbox's declaration
mode, which binds no host API. Its principal is a `plugin-build` subject with the plugin's owner,
the execution ID as its script ID, metadata carrying only the module's runtime imports, and no plugin
revision, provider or kernel identity. The code is not stored yet, so it has no pin: authority trusts
it as its owner (`user`), and every host capability is unavailable to it.

## Module Surface

Other modules use the public files listed for `backend-scripts` in `.fallowrc.json`. `ScriptRunRepository`,
`SandboxRepository`, and `SandboxWorkflowReferenceRepository` are public because automations, reminders,
changes, and plugin ingestion read and write runs, script pins, and workflow references inside their own
transactions.
