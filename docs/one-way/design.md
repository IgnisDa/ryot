# Design Note

Written on 2 Dec at `03dfcd87df` and approved by the user the same day, with the decisions below. It
settles the interfaces the phase files leave open. Each phase file's **Target** and **Decisions** still
apply; where this note is more specific, this note wins. Names below are proposals that the
implementing phase may adjust only to fit existing naming, not to change the shape.

## Approved decisions

1. **2.5 GiB servers get one slot**, like 2 GiB servers. Sandbox RSS peaked at 131 MiB against a
   1,024 MiB budget, so smaller slots may give 2.5 GiB servers a second slot back; that is separate
   work after phase 1, done only with measurements.
2. **User-facing importers and integrations stay as they are.** Every import source and integration
   a user can pick today keeps its name, input files or payloads, settings, webhook URLs and tokens,
   run reports and summaries. Only the internals behind them change. The merge gate in decision 3
   applies to each one, so `data-json` must not get slower when it moves onto the shared pipeline
   (436 records/s for events in [baseline.md](baseline.md)). If the shared pipeline cannot reach that,
   the phase stops and asks the user; it does not keep a second path.
3. **Merge gate.** A phase is blocked if any p50 in its paired run (base commit and head, same setup)
   is more than 10% slower, or if any new failure, timeout or refusal appears. A p50 between 5% and
   10% slower is explained in the PR.
4. **Workflows wake only through the job queue**, accepting one notification and claim per wake.
5. **Duplicate webhook deliveries are ignored for every source**, when the sender repeats a
   submission key. Under decision 2, this adds no required field, setting or URL change for plugin
   integrations: a delivery without a key behaves as today.
6. **This note is approved.** Phase 1 may start.
7. A `data-json` record over the per-record size limit is reported as an issue on that record; the
   rest of the document imports. (User decision, 3 Dec.)
8. Background runs that have waited 30 s take the next free sandbox slot, ahead of interactive
   waiters. (User decision, 3 Dec.)
9. Unanswered write confirmations are declined after 24 hours. (User decision, 3 Dec.)

## End state

| Job                       | One way                                                                                               | Phase |
| ------------------------- | ----------------------------------------------------------------------------------------------------- | ----- |
| Sandbox capacity          | One slot plan from `SANDBOX_MEMORY_BUDGET_MIB`; one admission rule; the sidecar orders CPU only         | 1     |
| Background work           | The job queue dispatches, retries, delays and recovers; the workflow engine only journals              | 2     |
| Waiting for a job         | A workflow awaits a deferred the job completes when it settles                                         | 2     |
| Running a plugin script   | `ScriptCalls` for every call; `workflow_step` is the only journal; one history row per background run  | 2     |
| Writes                    | One `Changes` type, one `ChangeSets.commit`, one set-based insert per table                           | 3     |
| Data intake               | One generic import pipeline; `data-json` and Data webhooks are a kernel source; one source catalog     | 4     |
| Account data formats      | One record schema, decoder, validator and reference mapper for backups and `data-json`                 | 4     |
| Plugin backend API        | Six definition helpers; one module per provider; one import path per environment                       | 5     |
| Shared code               | Cross-plugin and kernel/SDK pairs share one implementation at the layer phase 6 names                  | 6     |
| Settings                  | Every config key is read; internal tuning values are constants                                         | 1, 6  |

## Phase 1: slots and admission

**Plan.** `kernel/sandbox/src/host/memory-plan.ts` exports one function:

```ts
type SlotPlan = {
	readonly slots: number; // ≥ 1, or the plan is refused
	readonly backgroundLimit: number; // max(1, slots − 1)
	readonly slotBytes: { readonly run: number; readonly process: number; readonly hostCalls: number };
	readonly residentBytes: number; // the always-on processes
};
const planSlots: (input: { budgetBytes: number; visibleMemoryBytes: number }) => Result<SlotPlan, PlanRefusal>;
```

- A slot is a run's isolate heap (298 MiB), its process share (128 MiB) and its host-call memory
  (173 MiB). Host calls draw only from their own run's slot; there is no shared host-call pool. If
  phase 1's measurement shows one run's host calls need more than 173 MiB at p99 on the baseline
  dataset, the slot size changes, not the model.
- The budget default stays "the smaller of 1,536 MiB and half the visible memory", so 2 GiB gives one
  slot. The campaign's peak sandbox RSS of 131 MiB at a 1,024 MiB budget confirms the reservation is a
  ceiling, not a working set; the slot sizes are not lowered in this phase.

**Admission.** `SandboxSidecarAdmission.reserveRun(lane)` stays the only gate. It keeps two FIFO
queues: an interactive waiter is served before any background waiter until the oldest background
waiter has waited 30 s with no background run admitted meanwhile, which then takes the next free slot
ahead of interactive waiters (approved decision 8), and at most `backgroundLimit` slots hold
background runs. Lane mode, shared mode, the per-lane pools, the job-queue background halving in
`scripts/executions/queues.ts` and the `fold` kind's own limit are deleted. The sidecar keeps CPU
slots and thread priority, which order CPU, not admission.

**Derived values.** Job kinds whose handlers reserve a sandbox run get `concurrency: slots`; admission,
not the kind, decides who runs. The database pool size becomes `fixed + slots × perRun`, with both
constants in `platform/database`. `SANDBOX_PER_USER_SIDECARS`, `SANDBOX_IMPORT_CONCURRENCY` and
`SANDBOX_WORKER_CONCURRENCY` are removed.

## Phase 2: the job queue dispatches, the engine journals

### Job queue additions (`kernel/backend/src/platform/jobs`)

- **One running job per key.** The claim skips a queued job whose `(kind, key)` already has a running
  job. Today two jobs with one key can run at once (one running, one queued and claimed); workflow
  activations must not.
- **Per-job retry.** `enqueue` options gain `maxAttempts`, `backoff` and `retryUntil`; the kind's values
  are the defaults. After-hook retry policies use them.
- **Completion targets.** `enqueue` gains `completes?: { workflowName, executionId, deferredName }`,
  stored on the job row. When the job settles for good (success, or failure after its last attempt),
  `settle` writes the deferred's exit through the engine store and queues the execution's activation,
  in the same transaction that removes or fails the job.

### Engine (`kernel/backend/src/platform/workflow/engine.ts`)

- **Activation job.** One kind, `workflow-activation`, payload `{ workflowName, executionId }`, key
  `workflowName + executionId`, so at most one activation runs per execution and repeated wake-ups
  collapse into one queued job. Its handler loads the execution and runs it until it completes or
  suspends, then returns. Its concurrency is a constant: activations mostly wait, and sandbox work
  inside them is bounded by admission.
- **Every wake is an enqueue.** `execute` inserts the execution row and queues its activation in one
  transaction. A deferred completion writes its step and queues the activation. A durable clock writes
  its step and queues the activation with `runAt = fireAt`; the activation records the clock as fired
  when it runs at or after that time. A child's completion queues its parent's activation. An explicit
  resume after a failed suspension queues one; nothing queues one for a failed run otherwise. The
  interrupt signal is a deferred like any other.
- **Deleted:** per-registration recovery paging (`recover`), the in-memory clock fibers (`armClock`,
  `FiberMap` of clocks), direct in-process wake paths, and the startup scan of active executions. Crash
  recovery is the job worker's: a running activation becomes queued again at startup.
- **Waiting on a job** is one helper, `awaitJob(kind, payload, options)`, that names a durable
  deferred, queues the job with `completes` pointing at it, and awaits the deferred. `awaitEntityImport`
  uses it, and its poll loop and backoff are deleted.
- Latency: an activation costs one `NOTIFY` and one claim more than today's in-process wake. Phase 2
  measures it on warm writes (after-hooks do not use it), imports and entity imports awaited by
  workflows.

### Scripts

- **One journal.** The script-execution workflow runs a sandbox activity inside its activation: it
  reserves the lease, replays with the `workflow_step` entries it already holds, and records new ones
  as steps. `sandbox_journal_entry`, its projection and rebuild, the interactive and background replay
  job kinds and `scripts/replay`'s job entry points are deleted.
- **Assistant `execute` code** starts a script-execution workflow whose input carries the
  model-written source and the assistant turn's principal. The turn awaits it like any child.
  `agent_script_execution` and the replay loop in `scripts/agent/service.ts` are deleted.
- **One history table**, `script_run`, created from `automation_run` with a `kind`
  (`after-hook`, `workflow`, `assistant`) and the columns all three need: script identity and pins,
  principal, root causation and budget, status, timing, output, error, truncated logs, and artifact
  expiry. Attempt columns (`attempt_count`, `next_attempt_at`, `retry_policy`) and
  `automation_run_attempt` are dropped; the job row holds the attempt while it is queued or running.
  `AUTOMATIONS_HISTORY_RETENTION_DAYS` prunes `script_run`.
- **After-hooks.** The source transaction inserts the `script_run` row and queues a `script-run` job
  with the hook's retry policy as per-job retry options. `AUTOMATIONS_RETRY_WINDOW_DAYS` keeps
  bounding which triggers are planned.

## Phase 3: one change type, one commit

**Type.** `Changes` (`kernel/backend/src/modules/changes/changes.ts`) uses the same part names and
shapes as the plugin wire `ChangeSet` (`packages/contract/src/modules/changes/change-set.ts`), plus
kernel-only parts. A decoded plugin change set is already a `Changes`; `fromScriptChangeSet` is
deleted. Who owns what a commit writes (user, plugin revision, provider) comes from the writer, not
from fields copied into the change set. The wire schema has no kernel-only parts, so a script cannot
send them; validation also refuses them for a script writer, so a kernel caller that passes a script's
changes through cannot smuggle them in.

**Commit.**

```ts
type CommitOptions<E> = {
	readonly writer?: { readonly kind: "kernel" } | { readonly kind: "script"; readonly principal: ScriptExecutionPrincipal };
	readonly receipt?: CommitReceipt<CommitResult, A>; // replaces commitOnce and commitScript's receipt
	readonly idempotency?: { readonly key: string; readonly kind: IdempotencyKind }; // builds the keyed receipt
	readonly importItem?: { readonly runId: ImportRunId; readonly itemId: string }; // replaces commitImportItem
	readonly precondition?: CommitPrecondition<E>;
	readonly queueFolds?: true;
	readonly verbatimIdentities?: { readonly entities?: true; readonly relationships?: true; readonly events?: true };
	readonly independentEvents?: true;
};
const commit: <A, E>(changes: Changes, command: DomainLifecycleCommand, options?: CommitOptions<E>) => Effect<A, …>;
```

- `commitOnce`, `commitEventsKeyed`, `commitScript`, `commitImportItem` and
  `EntitiesService.persistPrepared*` are deleted; their logic becomes preparation and write steps of the
  one pipeline. `KernelSignals.commit` calls `commit`.
- `relationships.deletesById` merges into `relationships.deletes`, whose target is
  `{ relationshipId } | { source, target, relationshipSchema, key? }`.

**Inserts.** Each table's repository owns one set-based insert (`insertMany(rows)`, one statement per
batch, `unnest` of column arrays) used by the commit pipeline and by restore. Restore is its own
command: one transaction, original IDs and timestamps, no hooks, policies, notifications or reminders,
and folds queued for rebuild after it commits.

## Phase 4: one intake pipeline and one record schema

**Run-scoped keys.** In `packages/plugin-backend-sdk/src/imports.ts`:

- An entity intent may declare `runKey`. The first item of a run that commits an entity under a run
  key records `(runId, runKey) → entityId` on its `import_item` result; a later item that declares the
  same key gets an issue.
- Every entity reference field (`entityAlias`, `sessionEntityAlias`, `sourceAlias`, `targetAlias`,
  `subjectEntityAlias`) accepts `string | { runKey: string }`. A string is an alias within the item, as
  today. `{ runKey }` resolves from the run's recorded keys; an unknown key is an issue on that intent,
  not a run failure.
- **Event batching.** Consecutive event-only items whose references all resolve commit as one
  independent-events change set. This is today's `data-json` behavior, moved into the generic apply
  step, so every source gets it.

**Kernel source.** `data-json` is a kernel import source and integration provider, a source-zero
kernel script under `definitions/kernel-scripts`. Its workflow reads the upload or webhook body,
decodes it with the shared record decoder, and emits generic chunks: one item per entity (its `key`
becomes `runKey`), then relationships and events referencing `{ runKey }`. It runs under the importing
user's principal with the kernel definition owner. `data-workflow.ts` is deleted.

**One source catalog.** Import sources and integration providers are one catalog entry type with the
capabilities a source declares (manual upload, webhook, sync), replacing `catalog/import-sources.ts`
and `catalog/integration-providers.ts`. Every webhook delivery creates one run; a delivery's
submission key is the run's idempotency key for every source, which is what Data webhooks do today.
What users see of each source and integration does not change (approved decision 2).

**Records.** `packages/contract/src/modules/data-records` defines `DataEntityRecord`
(`custom | existing | provider | reference`), `DataRelationshipRecord` and `DataEventRecord`, with the
property and timestamp codecs already shared. Fields only a backup restores (timestamps, provenance,
translations, dependency identity, scope, order keys) sit in an optional `restore` field, and the
`reference` kind always has one; the `data-json` document refuses both. `kernel/backend/src/modules/data-records`
owns the per-record decoders, used by the `data-json` document and by each backup entity,
relationship and event row, which restore maps to and from these records; `validateRecords` and
`mapReferences` live there too. Graph validation differs by design: `validateRecords` is
`data-json`'s only, because backups must restore cyclic references that incremental run-key writes
refuse, restore refuses the whole archive on any invalid row while `data-json` fails single records,
and restore streams archives up to 1,088 MiB through staging tables, checking references in the
database, while `validateRecords` holds the graph in memory. The archive stays version 1.

## Phase 5: six definition helpers

Each helper carries everything the compiler needs; `defineManifest` and the authored manifest entries
for code are deleted.

```ts
defineOperation({ slug, name, input, output, public?: { title, description, hints, auth, demo }, run })
// run(input, host) → Effect<{ output, changes? }>; without `public` it is internal (workflow steps)
defineWorkflow({ slug, name, input, output, checkpoint?, run })
defineAutomation({ slug, name, trigger, retry?, run })
defineAutomationPolicy({ slug, name, trigger, run }) // decisions only
defineProvider({ slug, name, entitySchema, operations: { details?, search?, resolve?, assets?, translate?, trending?, … } })
defineFold({ slug, subject, events, rollups?, value, load, replay, update })
```

- `defineProvider`'s `operations` values are the existing per-operation `run` functions with the
  contracts from `providerOperationContracts`, so one module replaces each provider's per-operation
  files and keeps one copy of its vendor helpers. The build still compiles one module per operation,
  stored as its own script, so a call evaluates only the code its operation reaches.
- `defineFold` replaces `defineScript` plus `foldSubjects`; its `subject`, `events` routing and
  `rollups` are what the entity schema's fold declaration holds today.
- The manifest `PluginScript` union becomes these six kinds; `kind: "script"` and the `activity` flag
  go. The assistant's internal wrapper is renamed `defineAssistantProgram` and is not exported from
  `plugin-backend-sdk`.
- **Import paths.** `plugin-kit` re-exports environment-neutral modules (RyotQL, recipes, Effect,
  schemas, messages); `plugin-backend-sdk`, `plugin-client-sdk` and `plugin-ui-sdk` export only their
  environment's code. A plugin lint rule refuses imports of `@ryot-app/contract`,
  `@ryot-app/ryotql` and `@ryot-app/ryotql-recipes`.

## What is not changing

- The third-party plugin platform, the sandbox isolation model (fresh isolate per run, shared
  processes) and the backup archive version.
- The V10 migration's SQL-to-SQL copy.
- Per-feature run tables (`import_run`, `backup_run`, `user_lifecycle_operation`,
  `signal_schedule_delivery`, `entity_enrichment_request`, `entity_provider_asset_sync`,
  `notification_delivery`).

## How each phase is measured

Against [baseline.md](baseline.md), on the same setup the baseline number came from, with the merge
gate in approved decision 3:

| Phase | Gate                                                                                                       |
| ----- | ---------------------------------------------------------------------------------------------------------- |
| 1     | `reserveRun` waits and warm-write p50 at 2 GiB and 4 GiB; fold drain at 1 and 2 slots                      |
| 2     | Warm writes, fold drain, import probe, entity imports awaited by workflows                                 |
| 3     | Warm writes, import probe, backup workload time and peak RSS, V10 migration time                           |
| 4     | Import probe (both families), backup workload                                                              |
| 5     | Provider call latency cold and warm, warm writes, compiled module cache size                               |
| 6     | `bun run check` and affected tests; no performance gate unless a shared reader changes a read path         |
