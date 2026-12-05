# Phase 2: Background Execution

## Today

### Two durable mechanisms

- **Job queue**, `kernel/backend/src/platform/jobs` (~370 lines): one `job` row per unit of work,
  claimed with `FOR UPDATE SKIP LOCKED`, per-kind concurrency, retry with backoff, keyed
  deduplication, and its own crash recovery at startup. Kinds: `automation-run`, `backup-export`,
  `backup-restore`, `entity-import`, `entity-population`, `entity-translation`, `fold`,
  `fold-rebuild`, `fold-revision-replay`, `frequent-cron`, `integration-event-flush`,
  `integration-sync`, `notification-delivery`, `plugin-installation`, `provider-asset-sync`,
  `user-bootstrap`, `user-lifecycle`, and the interactive and background sandbox replay jobs in
  `scripts/executions/queues.ts`.
- **Workflow engine**, `kernel/backend/src/platform/workflow` (~1,600 lines): Ryot's own implementation
  of Effect's `WorkflowEngine` on `workflow_execution` and `workflow_step`. It has its own recovery
  (each registration pages its active executions), its own wake-ups (durable clocks and deferreds),
  checkpoints and step forgetting. Four workflows: assistant turns, import runs, integrations and
  script executions.

### How they interact

- **Workflows wait on jobs by polling.** `awaitEntityImport`
  (`entities/providers/entity-import-job.ts`) queues an `entity-import` job, then reads its state in an
  activity and sleeps on a `DurableClock` with exponential backoff up to 15 s, repeating until the
  job settles. A finished import can sit unnoticed for up to 15 s.
- **Workflows run sandbox replays as jobs.** `scripts/executions/workflow.ts` holds the step's journal
  (from `workflow_step`), copies it into `sandbox_journal_entry` ("projection"), and queues a sandbox
  replay job that reads the copy back (`scripts/executions/queues.ts`, `scripts/replay/`). The copy can
  go missing and is rebuilt (`SANDBOX_WORKFLOW_MAX_PROJECTION_REBUILDS`).

### Script calls and their records

`ScriptCalls` (`scripts/executions/calls.ts`) is already the one call layer: operations, after-hooks,
policies and folds all run through it. The duplication is in what each route records:

| Route                    | Records                                                                                                    | Duplicates                                                        |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| After-hooks              | `automation_run` (status, `attempt_count`, `next_attempt_at`, `retry_policy`), `automation_run_attempt`, one `automation-run` job per attempt | The job queue's attempts, backoff and status                      |
| Workflows                | `workflow_execution`, `workflow_step`, `sandbox_journal_entry`                                             | `sandbox_journal_entry` copies `workflow_step` for the replay job |
| Assistant `execute` code | `agent_script_execution` with a `journal` column; `scripts/agent/service.ts` runs its own replay loop with the workflow journal types | A second copy of the workflow replay loop                         |

## Target

- **The job queue is the only dispatcher.** It owns claiming, concurrency, retry and backoff, crash
  recovery and delayed runs.
- **The workflow engine only journals**: steps, checkpoints, deferreds. A resume job activates an
  execution; a durable clock is a delayed resume job; completing a deferred queues one. The engine's own
  recovery paging and wake paths are deleted. `engine.ts` is Ryot's code, so this changes Ryot's
  engine, not Effect.
- **A workflow waiting on a job uses a deferred** that the job completes when it settles. No polling.
- **One journal, `workflow_step`.** The workflow activation reserves a sandbox lease itself and runs
  the replay with the journal it already holds. `sandbox_journal_entry`, the projection and its rebuild
  logic, and the sandbox replay job kinds are deleted.
- **Assistant `execute` code runs as a script workflow execution**, through the same replay loop.
  `agent_script_execution` and the loop in `scripts/agent/service.ts` are deleted.
- **After-hook attempts are job attempts.** The hook's retry policy sets the job's attempts and
  backoff. `automation_run_attempt` and the attempt bookkeeping in `automations/run-job-live.ts` and
  `attempt-repository.ts` are deleted. One script-run history row per background script run
  (after-hooks, workflows, assistant code) keeps pins, status, logs, error, timing and output for the
  retention period. Causation, the root budget and pinning rules are unchanged.
- **Only workflows journal.** Operations, after-hooks, policies and folds are single invocations with
  no journal rows, as today. Folds and other high-volume jobs stay plain jobs.
- **Job kinds that run sandbox work take their concurrency from the slot count** (phase 1), not from
  their own constants (`automation-run` 16, `fold` 4, import concurrency). Phase 1's admission rule
  stays the only priority mechanism.

## Decisions

Decided on 2 Dec:

1. **One journal.** `sandbox_journal_entry` only copies `workflow_step` so a separate replay job can
   read it; running the replay inside the activation removes the need for the copy.
2. **Per-feature run tables stay.** They hold state users or the domain need, not dispatch state:
   `import_run`, `backup_run` and `user_lifecycle_operation` (progress, failures, artifacts users see),
   `signal_schedule_delivery` (delivers an occurrence once), `entity_enrichment_request` (joins and
   deduplicates population requests), `entity_provider_asset_sync`, and `notification_delivery`, whose
   claim fences an external send against a repeated job attempt. None of them retries work itself.
3. **Rule for job versus workflow:** a unit of work is a plain job unless it must resume partway with
   recorded results after a crash. `entity-import` stays a job; its waiters use a deferred.
4. **After-hook latency.** The script-run job is queued in the source transaction, as `automation-run`
   is today, so no round trip is added. Only workflows write journal rows, so a write's after-hooks
   don't add `workflow_execution` or `workflow_step` rows.

## Done when

- Only the job queue dispatches; `platform/workflow` has no recovery or wake loop of its own.
- No workflow polls a job.
- `sandbox_journal_entry`, `agent_script_execution` and `automation_run_attempt` are gone; one
  script-run history table covers background script runs.
- Warm writes, imports, fold latency and entity imports awaited by workflows are no worse than
  baseline.
