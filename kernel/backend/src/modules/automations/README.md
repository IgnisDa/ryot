# Automations

Automation triggers record participating after hooks. Change triggers retain exact before/after snapshots when after hooks match. Signal triggers retain emitted payloads and recipients; provider-import completion triggers retain provider identity when hooks match. Policies persist nothing: they have no trigger, run, or job rows.

## Planning And Execution

Owning services commit the source write, its matching pinned after-hook runs and their jobs in one transaction; sandbox work starts only after commit. Policies (before hooks) run in deterministic order before the source write, cannot perform mutations, and may accept, reject, or transform the command draft. After hooks run independently, so one failure does not roll back committed source data or prevent sibling hooks. A write without matching hooks leaves no automation snapshots or dummy parent trigger.

Each run is an `after-hook` row of the scripts module's `script_run` history table. It pins the exact
sandbox script, its input projection, plugin revision and configuration revision accepted during
planning; kernel runs pin a source-zero script with null revisions. A kernel signal runs the kernel
automation its schema's `notificationHookSlug` names only when that automation's trigger `targets`
match the signal. Its `script-run` job starts the
run, derives a deterministic invocation from retained evidence and the pinned projection, and records
one bounded outcome: logs, error, failure kind, output and timing. A hook returns `{ changes? }`, and a
succeeded run commits them through `ScriptChanges` in the transaction that settles it. The run row is
the receipt: the commit locks it and stops if the run is already settled, so a run never commits
twice, and everything it commits carries one causation execution ID whichever attempt commits it. A
change set that conflicts with a newer write, or whose policy could not run, fails the run as
`resource-unavailable`; a policy rejection or refusal as `business-failure`; an invalid change set as
`invalid-output`. Compatible upgrades keep accepted pins,
but current account and installation authority still applies: unavailable or quarantined
installations fail with a typed boundary reason without replacing code or deleting history.

`LifecyclePlanner.plan` runs on the caller's active transaction and returns either `NoHooks` or a persisted trigger with ordered pinned after-hook runs. Callers resolve signal audiences and supply recipients; the planner deduplicates the actor. A trigger over the root budget records its omitted hooks in `blockedReason` and queues no runs; the source write still commits.

A `PolicyRequest` (`lifecycle/policies.ts`) describes, in memory only, the writes one policy call
decides: resource, scope user, causation, time, entity references and each item's payload.
`LifecyclePolicies.match` resolves its matching policies on the caller's transaction under the catalog
lock, ordered by position, plugin and hook slug, each with its plugin, configuration and script pins.
`LifecyclePolicies.run` calls one policy once with every item it targets: it pins the script for a
`before`-stage subject naming no run or trigger, prepares the invocation in a short transaction of its
own, runs it through `ScriptCalls` on the request's lane, and requires one decision per targeted item.
A policy that cannot be prepared or run fails with `AutomationPolicyExecutionError` and its sandbox
failure kind. Owning services share one adapter:

- `matchPolicies` chunks a batch and matches each chunk on the commit transaction;
- `applyPolicies` calls each chunk's policies in order with the items earlier policies left active,
  and classifies a failure as `PolicyUnavailable` (a `resource-unavailable`, `timeout` or
  `infrastructure` run, which callers retry) or `PolicyRejected` (`policy-execution-failed`);
- `acceptedPolicyRequests` gives each item its accepted request or fails it with `PolicyRejected`.

The commit never retries a policy failure itself.

Signals are written only as a change set's `signals` part, which `SignalEmissionService.planSignal` plans in the commit transaction. The kernel signal writer’s `commit` commits one signal the kernel emits under a user's principal and its own command; durable callers run it in an activity. An optional ledger makes it conditional: its `check` is the commit's precondition, and its `record` stores the planned trigger in the commit transaction. A blocked trigger fails the commit with `KernelSignalBlocked` instead, rolling it back so the ledger tries again. Signal schedule deliveries and disabled integrations emit their signals through it.

`LifecyclePlanner.planChanges` plans committed change triggers together: it plans each trigger, then runs `LifecycleWork.derive` once for the list. Derivation returns the writes plugins declare, such as membership rules; those writes join the source transaction and their triggers are planned the same way. A change set declares the relationships it writes itself (`declareExplicitRelationships`) before its entity saves plan, so a membership derived from those saves leaves such a relationship to the change set's own write instead of conflicting with it. `planChange` is the one-trigger case.

The automations feature Layer constructs the planner with its resolver, script run repository, trigger repository and job queue. The planner implementation keeps those collaborators as constructor requirements; transaction-scoped catalog reads use the same resolver instance throughout a plan.

A `once-per-subject` event policy receives at most one item per subject in each call. Batch owners keep a subject's items in one policy chunk, so it runs once per subject.

A logical batch opens, records its changes and seals inside one transaction. Before its first write it resolves its applicable batch-hook candidates and pins their revisions and scripts in that transaction's memory. Only batches with candidates keep committed item change evidence. Sealing creates matching immutable batch triggers and runs before the transaction commits. A batch hook receives changed items belonging to its exact definition owner in its scope/resource chunk, even when only some match its local targets. Its pinned projection selects properties. Item hooks (`frequency` omitted or `"item"`) match only non-batch triggers and batch hooks match only batch triggers. `executionScope` is compared against the run's `executionUserId`, not the trigger's scope user.

`LifecyclePlanner.planBatch` groups committed evidence by scope user and chunks it in item order by both `AUTOMATIONS_BATCH_MAX_ITEMS` and the batch payload byte budget. It derives each chunk's trigger from the write identity and chunk index. Invocation preparation applies the pinned run projection and enforces the 64 KiB sandbox context limit. The service owning a multi-item write seals one batch per resource.

Planning takes the per-plugin configuration lock in shared mode, because it only reads the pointers it pins; configuration writers take the same key exclusively. The root advisory budget lock applies when matching automation work is admitted, not for a no-hook write. The resolver caches locked catalogs within a transaction. The trigger repository persists a participating trigger's final decision once, before any recipients or runs, in the same transaction. The planner then admits each run's execution user and queues one `script-run` job per new run, with the run ID as job ID and key, so replays and repeated plans cannot queue it twice.

Retry policy belongs to the pinned after hook and becomes the job's options: its attempt limit, initial and maximum backoff, and the run's artifact expiry as the retry deadline. Only classified infrastructure failures retry automatically, and external HTTP hooks require explicit run-ID idempotency. A retryable failure on an attempt the job may repeat records its outcome, puts the run back to `queued` and fails the job, which runs it again after its backoff; on the job's final attempt, or for any other failure, the run settles as `failed`. A run whose execution user is disabled is skipped. No caller waits for after hooks. Missing retained evidence, a missing or incompatible projection, non-JSON projected data, projected input over 64 KiB, and projected-schema failure all fail closed with bounded preparation diagnostics. Execution records remain internal; there is no history page, manual retry API, or RyotQL catalog access to them.

## Causation And Limits

Every trigger carries an initiator, source, execution ID, root execution ID, depth, optional parent trigger, and optional parent run. Changes an after hook returns derive this context from the trusted run: they commit under `automationLifecycleCausation` with the run's execution ID, so the triggers they cause are planned and budgeted as the run's children; plugin input cannot choose its parents. The triggers they cause link to the run's trigger as their parent trigger. The root budget blocks descendants beyond the configured depth or run count and records omitted hooks without executing them.

Notification subscriptions remain user configuration and select an exact plugin/kernel owner plus local signal slug. Formatter hooks resolve within that owner. A signal trigger snapshots its recipient set, then creates at most one run for each matching user/hook pair. Entity, event, relationship and provider-import evidence carries the stored schema owner; event matching also includes its parent entity schema. Provider-import completion uses the same trigger, run, causation, retry, and history model as domain mutations.

Every hook target names its owner: `self`, `kernel`, or a declared dependency package. Entity, event and relationship targets of user-scoped after hooks may name kernel schemas, such as the `member-of` relationship whose `update` a membership's notes edit produces, or a dependency's schemas. Before policies and signal and import targets remain local to their plugin. The resolver resolves a dependency owner per execution user among that user's executable plugins, so a target whose package the user lacks matches nothing; batch pins carry the owners their catalog resolved. Each run stores the owners its hook's targets resolved to when it was planned, and preparation selects the batch items it receives by them, so later catalog changes never alter its input. A run is skipped as `owner-unavailable` when a plugin owning data it receives, other than its own, is no longer executable for its user when it starts; item and batch runs behave alike. Matching requires the stored schema owner, not the name; a plugin may declare a local `collection` independently. A target on a schema its dependency no longer declares matches nothing and makes the plugin's `needsUpdate` true. Reacting to other owners' data does not change the executing plugin's domain-write principal; kernel collection writes still require the existing explicit collection capability.

Retained triggers remain complete immutable evidence for participating hooks; projection narrows only the sandbox invocation. RyotQL exposes current state only and cannot reconstruct trigger-time evidence. Later updates, deletion, or plugin changes must not alter accepted execution input. Automation-history pruning first fails runs that can no longer settle (an after-hook run whose job failed for good or is gone, as when it crashed the backend repeatedly, or a workflow run whose execution is no longer active), then removes retained trigger payloads, script pins and settled runs past their retention, without removing event write counts. A crash does not consume one of the hook's attempts: the job queue reruns the crashed attempt (see [jobs](../../platform/jobs/README.md#running)).

User-owned commands carry the account's user ID. Admission checks account retirement under the account row lock on committing writes. Workflow executions record the account they work for at admission. Account reset closes admission, interrupts those executions, and deletes the account's jobs, workflow executions, and idempotency keys, so a recreated account can run the same deterministic executions again.
