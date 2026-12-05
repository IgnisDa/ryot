# Phase 2 Measurements: Background Execution

Measured on 2–3 Dec at the phase 2 head `4c57723161` on the measurement host. The base is the phase 1
head `d02ab9b43a`, measured the day before on the same host and dataset (`phase-1.md`, commit
`c60c2431a4` on `t3/phase-one-sandbox-measurements`). The base was not rerun. Aggregates only.

## Verdict

Phase 2 passes its gate. The enabled users' fold drain is 5.1% slower than base. That is in the
explained band; the time per successful fold is unchanged. Warm writes are faster in every window. No
probe saw a failure, timeout or refusal. Two items need attention: after-hook jobs wait up to 17.7
minutes behind four writing users, and the cron window has a new `script_run` statement.

| Gate metric                                | Base `d02ab9b43a` | Head `4c57723161` | Change | Verdict |
| ------------------------------------------ | ----------------- | ----------------- | -----: | ------- |
| Fold drain, 1 slot (last successful fold)  | 5,214 s           | 5,481 s           | +5.1%  | Explained (below) |
| Warm-write p50, owner (geomean, 5)         | –                 | –                 | −11.9% | Pass (p95 −23.8%) |
| Warm-write p50, median user (geomean, 5)   | –                 | –                 | −8.5%  | Pass (p95 −16.7%) |
| Warm-write p50, four users (geomean, 23)   | –                 | –                 | −8.7%  | Pass (p95 −14.7%) |
| Entity imports awaited by workflows        | Not covered       | Not covered       | –      | No host probe (below) |
| Failed interactive folds, refusals, statement timeouts | 0 / 0 / 0 | 0 / 0 / 0     | –      | Pass |

- **Fold drain, +5.1%.**
  - **Time per fold:** head completes 3,167 successful folds by listen + 5,481 s; base completed
    3,028 by + 5,214 s. That is 1.731 s per successful fold against 1.722 s (+0.5%).
  - **Single slot shared with asset syncs:** 3,317 failing provider asset syncs, each now a
    `ScriptExecutionWorkflow` run, used 613 s of attempt time. Fold attempts used 4,460 s.
  - **Host load:** other tenants averaged 0.53 cores in the window, against 0.35 on base.
  - **No churn:** the disabled-user fold churn is gone (`09cb22a82d`), so nothing was parked. The
    whole queue empties at listen + 5,508 s; base took 9,681 s, with parking.
- **Warm writes.** All five owner scenarios and four of five median-user scenarios are faster. In the
  four-user window, 6 of 23 scenarios are slower. The largest, `workout-save:exercise-long` for the
  second user, is +39.5% (6.5 → 9.0 s), a single scenario under concurrency. The other five are +1.9%
  to +11.7%.
- **Entity imports awaited by workflows.** No host probe covers a successful one, because the host
  blocks egress. Imports are covered by the local import probe in [phase-2-local.md](phase-2-local.md).
  The host run did exercise the awaited-job path once:
  - At 00:00 UTC, `workflow.media-monitoring-sweep` ran and awaited 100 `entity-population` jobs.
  - Claim wait p50 21 ms, p95 115 ms. Run time p50 288 ms, p95 6.9 s.
  - Every population failed on blocked egress, and the sweep ended `failed`.
  - Phase 1's run (09:31–20:36 UTC) never crossed midnight, so this path has no base number.

## Background execution

| Metric                                         | Base                           | Head                           |
| ---------------------------------------------- | ------------------------------ | ------------------------------ |
| Migration until listening (DB at 1.5 GiB)      | 1,262 s                        | 1,291 s                        |
| Whole queue drained after listening            | 9,681 s (disabled folds parked) | 5,508 s (nothing parked)      |
| Rebuild markers max / peak due jobs            | 543 / 52,326                   | 118 / 2,768                    |
| Successful folds / sandbox attempts in drain   | 3,028 / 4,968                  | 3,167 / 5,839                  |
| Attempt p50 / p95, host calls per attempt      | 356 / 2,413 ms, 3.5            | 268 / 2,589 ms, 3.2            |
| `reserveRun` in drain p50 / p95 / max          | 15 ms / 1.9 s / 30.1 s         | 388 ms / 2.5 s / 30.5 s        |
| `reserveRun` interactive, owner p50 / p95 / max | 0.1 / 0.3 / 1,479 ms          | 0.1 / 0.2 / 2,065 ms           |
| `reserveRun` interactive, median p95 / max     | 0.2 / 1,055 ms                 | 0.2 / 351 ms                   |
| `reserveRun` interactive, four users p50 / p95 / max | 635 / 2,928 / 12,020 ms  | 575 / 2,716 / 11,103 ms        |
| `reserveRun` background, four users p95 / max  | 6.4 / 747.7 s                  | 4.3 / 689.5 s                  |

- **Drain `reserveRun` waits** sit on the failing asset-sync workflows: p50 1.03 s, p95 3.6 s. Folds
  waited p50 0.05 s, p95 0.27 s, max 1.9 s. In phase 2 an activation reserves its sandbox lease
  itself; phase 1 first queued a slot-sized `sandbox-replay-background` job. The wait therefore shows
  up in admission instead of the queue.
- **Background waits in the four-user probe.**
  - **Sandbox admission:** the longest wait was 689.5 s, an after-hook `ScriptRunJob`; a fold
    waited 682.5 s. Phase 1's longest was 747.7 s.
  - **Job claims:** 375 `script-run` jobs waited p50 946 s, p95 1,035 s and max 1,060 s (17.7 min)
    to be claimed. Background folds waited p95 661 s and max 683 s.
  - **Backlog:** 310 after-hook runs were still queued when the probe ended. At stop the queue held
    312 jobs on head, as it did on phase 1, so the backlog predates phase 2. It comes from phase 1's
    one-slot priority rule.

  With one writing user, `script-run` claim waits are p50 111 ms and p95 185 ms.

### Job claims and activations

Head only: a measurement-only trigger logged every claim (`run_at` to claim) and every settled delete.

| Kind (whole run)       | Claims | Claim wait p50 / p95 / max   | Run p50 / p95      |
| ---------------------- | -----: | ---------------------------- | ------------------ |
| `workflow-activation`  |  3,525 | 13 / 54 / 1,025 ms           | 1.27 / 4.3 s       |
| `entity-population`    |    100 | 21 / 115 / 389 ms            | 0.29 / 6.9 s       |
| `script-run`           |    813 | 508 s / 1,014 s / 1,060 s    | 0.45 / 4.0 s       |
| `fold` (background)    |  3,354 | 2,562 s / 4,684 s / 5,070 s  | 1.21 / 5.0 s       |

The fold row's claim waits are drain queue depth: up to 2,674 folds queued at one slot. Workflow
activation adds little overhead. 3,422 executions took 3,525 activations, 1.03 per execution, and
activations were claimed within 54 ms at p95.

### Cron window and `script_run`

| Metric (15-min steady window)                  | Base              | Head              |
| ---------------------------------------------- | ----------------- | ----------------- |
| All statements                                 | 258, 860 ms       | 252, 1,240 ms     |
| `workflow_execution` root lookup (3 calls)     | 206 ms (69 ms each) | 237 ms (79 ms each) |
| `script_run` / `automation_run` pin clearing (3 calls) | 0.2 ms    | 154 ms (51 ms each) |
| Other tenants' CPU                             | 0.39 cores        | 1.02 cores        |

- **Root lookup.** The query is unchanged in phase 2. It is a sequential scan of `workflow_execution`
  with one index lookup per completed root, so it grows with completed executions: 3,419 at the
  window, almost all asset-sync runs. Unloaded, it takes 38 ms.
- **Pin clearing is new cost.** `ScriptRunRepository.clearExpiredScriptPins` reads `script_run`,
  which holds every background script run, including the 3,317 asset-sync workflow rows. Phase 1's
  `automation_run` was empty. Unloaded, it takes 3.7 ms. The 51 ms per call came with other tenants
  at 1.02 cores, in a single window.
- **`script_run` volume.**
  - **After the drain:** 3,317 workflow rows, every one a failed asset sync, and 4 after-hook rows.
  - **Per write:** the owner and median windows each added 161 after-hook rows for 230 writes, about
    1.2 KB per row.
  - **At stop:** 4,507 rows and 7.5 MB: 3,422 workflow rows, 812 succeeded after-hooks and 273
    queued or running.
  - **Workflow tables:** `workflow_execution` and `workflow_step` (3,422 / 13,903 rows) take
    32.7 MB.

## Other measurements

| Metric                                           | Base                    | Head                    |
| ------------------------------------------------ | ----------------------- | ----------------------- |
| App container peak (cgroup)                      | 885 MiB                 | 884 MiB                 |
| App peak since start during drain                | 1,046 MiB               | 990 MiB                 |
| Sandbox RSS max, drain / four users              | 156 / 125 MiB           | 171 / 127 MiB           |
| Library-check (118 reads, geomean vs base)       | –                       | p50 −7.5%, p95 −10.7%   |
| Page load, 11 reads in parallel (1 sample)       | 9,251 ms (outlier; reruns 2.3–2.4 s) | 2,748 ms   |
| Derived state after drain                        | 35,046 / 13,749 / 128,001 | 35,046 / 13,749 / 128,001 |
| Subjects not ready at stop                       | 52,224 (disabled users) | 0                       |

Derived state is relationship values, values with a sort key, and rollup rows. All probes passed:
sanity, library-check, owner, median user (rank 20 of 40) and four users.

## Conditions

- **Host and dataset:** `file2.sql` (sha256 prefix `2ff92d43`), migrated by the legacy migration.
  - App: 2 CPU / 2 GiB, planned `slots=1 backgroundLimit=1`.
  - Database: 1.5 GiB until listening, then lowered live to 768 MiB, as on phase 1, because of the
    known V10 migration OOM. Default `SANDBOX_MEMORY_BUDGET_MIB`.
  - Probes, guard, egress block and the asset-sync parking at listen + 3,530 s are as on phase 1.
- **Demo stopped:** the demo app and its database were down from 21:25 to 01:28 UTC. They were
  started again afterwards (database first) and both report healthy.
- **Other tenants' CPU:** 0.32–0.39 cores in the probe windows (base 0.32–0.40), 0.53 in the drain
  (base 0.35) and 1.02 in the steady window (base 0.39).
- **Claim triggers:** two measurement-only row triggers in a `perf` schema logged job claims and
  settled deletes on head. They add one insert per claim and one per settle. Base had none.
- **Restart:** the run restarted the app once before sanity, as phase 1 did. Then the slim probe image
  disappeared from the host, most likely to the host's image cleanup (disk was at 81%). The image was
  reloaded and kept by an idle container. The driver resumed at its restart step, which recreates the
  app; the steady window had already run.

## Failures

- **Provider asset syncs** fail with egress blocked, as on phase 1: 3,317 in the drain, each recorded
  as a failed `script_run` row.
- **`workflow.media-monitoring-sweep`** failed at 00:00 UTC because its 100 provider populations hit
  blocked egress ("Provider population failed"). It is the run's only failed workflow execution and
  comes from the environment, not phase 2.
- **V10 migration** still needs the database at 1.5 GiB. It was not retried at 768 MiB.
- **Probe image** vanished before sanity (above). There was no measurement impact.
