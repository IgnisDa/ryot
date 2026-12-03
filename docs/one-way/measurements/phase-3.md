# Phase 3 Measurements: Writes

Measured on 3 Dec at the phase 3 head `8f95f1b979` on the measurement host. The base is the phase 2
head `4c57723161`, measured on 2–3 Dec on the same host and dataset (`phase-2.md`, commit `2641e16221`
on `t3/phase-two-host-measurement`). The base was not rerun. Aggregates only. The import probe and the
backup workload are measured locally in [phase-3-local.md](phase-3-local.md).

## Verdict

Phase 3 passes its gate. Migration until listening is 6.3% slower than base. That is in the explained
band; the database did the same work and the slower phase has no phase 3 change. The fold drain is
22.9% faster, and all three warm-write windows are within ±2.2%. No probe saw a failure, timeout or
refusal.

| Gate metric                                            | Base `4c57723161` | Head `8f95f1b979` | Change | Verdict |
| ------------------------------------------------------ | ----------------- | ----------------- | -----: | ------- |
| Warm-write p50, owner (geomean, 5)                     | –                 | –                 | +2.2%  | Pass (p95 +35.5%, below) |
| Warm-write p50, median user (geomean, 5)               | –                 | –                 | −0.6%  | Pass (p95 +3.7%) |
| Warm-write p50, four users (geomean, 23)               | –                 | –                 | +1.6%  | Pass (p95 +0.1%) |
| Fold drain, 1 slot (last successful fold)              | 5,481 s           | 4,227 s           | −22.9% | Pass |
| V10 migration until listening (DB at 1.5 GiB)          | 1,291 s           | 1,372 s           | +6.3%  | Explained (below) |
| Failed interactive folds, refusals, statement timeouts | 0 / 0 / 0         | 0 / 0 / 0         | –      | Pass |

- **Migration, +6.3%.**
  - **One legacy phase:** "legacy descriptions → Markdown" took 238 s against 125 s. The other
    phases sum to 515 s against 538 s.
  - **No phase 3 change on that path:** phase 3 changes no legacy migration, no media plugin
    description normalizer and no `entity` schema. Its only migration converts `script_run.output`
    to `json`.
  - **Same database work:** the phase is one `UPDATE` of `entity` in a single transaction. The
    database used 1,136 CPU-s over the whole migration against 1,159 CPU-s on base. Other tenants
    averaged 0.47 cores against 0.32.
- **Fold drain, −22.9%.**
  - **Time per fold:** head completes 2,896 successful folds by listen + 4,227 s; base completed
    3,167 by + 5,481 s. That is 1.460 s per successful fold against 1.731 s (−15.7%).
  - **Same result, fewer folds:** 2,891 fold jobs were claimed in the drain against 3,179. Derived
    state after the drain is identical.
  - **Less slot time:** fold attempts used 3,369 s of the single slot against 4,460 s. RyotQL time
    under folds was 2,606 s against 3,587 s.
  - **Quieter host:** other tenants averaged 0.35 cores in the drain against 0.53 on base, so part
    of the gain is the host.
- **Warm writes.**
  - **Owner:** 2 of 5 scenarios are slower. `review-delete:show-long` is +17.3% (1,111 →
    1,303 ms). Its server p50 rose 255 ms and its fold p50 272 ms (760 → 1,032 ms). Statements per
    write are unchanged. The same scenario for the median user is +0.6%.
  - **Owner p95:** the +35.5% comes from that scenario (1,677 → 6,801 ms, server max 7,075 ms) and
    `progress-log:show-long` (2,466 → 3,949 ms). In the owner window, fold p95 rose from 3,206 to
    4,447 ms.
  - **Median user:** 3 of 5 scenarios are slower, at most +4.3%.
  - **Four users:** 13 of 23 scenarios are slower. The largest is the third user's
    `progress-log:show-long` at +62.1% (4,722 → 7,654 ms), a single scenario under concurrency. Two
    scenarios moved the other way: the second user's `workout-save:exercise-long` is −40.8%, which
    reverses phase 2's +39.5%, and `progress-log:show-long` is −35.0%.

## Background execution

| Metric                                               | Base                    | Head                    |
| ---------------------------------------------------- | ----------------------- | ----------------------- |
| Migration until listening (DB at 1.5 GiB)            | 1,291 s                 | 1,372 s                 |
| Whole queue drained after listening                  | 5,508 s                 | 4,241 s                 |
| Rebuild markers max / peak due jobs                  | 118 / 2,768             | 118 / 2,744             |
| Successful folds / sandbox attempts in drain         | 3,167 / 5,839           | 2,896 / 5,792           |
| Attempt p50 / p95, host calls per attempt            | 268 / 2,589 ms, 3.2     | 206 / 1,942 ms, 3.1     |
| `reserveRun` in drain p50 / p95 / max                | 388 ms / 2.5 s / 30.5 s | 692 ms / 2.1 s / 30.1 s |
| `reserveRun` interactive, owner p50 / p95 / max      | 0.1 / 0.2 / 2,065 ms    | 0.1 / 0.2 / 2,931 ms    |
| `reserveRun` interactive, median p95 / max           | 0.2 / 351 ms            | 0.2 / 906 ms            |
| `reserveRun` interactive, four users p50 / p95 / max | 575 / 2,716 / 11,103 ms | 571 / 2,623 / 9,850 ms  |
| `reserveRun` background, four users p95 / max        | 4.3 / 689.5 s           | 3.6 / 740.7 s           |

- **Drain `reserveRun` waits** sit on the failing asset-sync workflows, as on base: p50 0.98 s, p95
  2.8 s. Folds waited p50 0.08 s, p95 0.26 s, max 1.9 s (base 0.05 / 0.27 / 1.9 s). The 3,454 asset
  syncs used 573 s of attempt time against 613 s.
- **Background waits in the four-user probe** are unchanged from phase 2:
  - **Sandbox admission:** the longest wait was 740.7 s, a fold; an after-hook `ScriptRunJob`
    waited 669.7 s. Base's longest was 689.5 s.
  - **Job claims:** 432 `script-run` jobs waited p50 908 s, p95 961 s and max 977 s (base 946 /
    1,035 / 1,060 s). Background folds waited p95 675 s and max 741 s (base 661 / 683 s).
  - **Backlog:** 218 after-hook runs were still queued at stop (base 272). The queue held 257 jobs
    (base 312).

## Cron window

| Metric (15-min steady window)                          | Base                | Head                |
| ------------------------------------------------------ | ------------------- | ------------------- |
| All statements                                         | 252, 1,240 ms       | 252, 1,188 ms       |
| `workflow_execution` root lookup (3 calls)             | 237 ms (79 ms each) | 230 ms (77 ms each) |
| `script_run` pin clearing (3 calls)                    | 154 ms (51 ms each) | 152 ms (51 ms each) |
| Signal schedule target read (3 calls)                  | 120 ms              | 166 ms              |
| `plugin_config_revision` cleanup candidates (3 calls)  | 154 ms              | 97 ms               |
| `user_integration_provider` read (9 calls)             | 66 ms               | 104 ms              |
| Completed workflow executions at the window            | 3,419               | 3,454               |
| Other tenants' CPU                                     | 1.02 cores          | 0.39 cores          |

- **Pin clearing is not host load.** It took 51 ms per call again, with other tenants at 0.39 cores
  instead of 1.02. Phase 2 attributed its 51 ms to tenant load; the cost follows `script_run`, which
  holds 3,454 failed asset-sync workflow rows after the drain.
- **Root lookup** still scans `workflow_execution` with one index lookup per completed root. It holds
  3,454 completed roots, almost all asset-sync runs.
- These two statements are the reference for the coordinator's separate fix.

## Other measurements

| Metric                                           | Base                      | Head                      |
| ------------------------------------------------ | ------------------------- | ------------------------- |
| App container peak (cgroup)                      | 884 MiB                   | 865 MiB                   |
| App peak since start during drain                | 990 MiB                   | 981 MiB                   |
| Sandbox RSS max, drain / four users              | 171 / 127 MiB             | 148 / 121 MiB             |
| Library-check (118 reads, geomean vs base)       | –                         | p50 +4.9%, p95 +1.2%      |
| Page load, 11 reads in parallel (1 sample)       | 2,748 ms                  | 2,605 ms                  |
| After-hook `script_run` rows per 230 writes, owner / median | 161 / 161      | 163 / 161                 |
| `script_run` at stop                             | 4,507 rows, 7.5 MB        | 4,537 rows, 7.1 MB        |
| Derived state after drain                        | 35,046 / 13,749 / 128,001 | 35,046 / 13,749 / 128,001 |
| Subjects not ready at stop                       | 0                         | 0                         |

Derived state is relationship values, values with a sort key, and rollup rows. All probes passed:
sanity, library-check, owner, median user (rank 20 of 40) and four users. Library reads are not in
phase 3's gate; the four comic-book reads answer `source-unavailable` on both sides.

## Conditions

- **Host and dataset:** `file2.sql` (sha256 prefix `2ff92d43`), migrated by the legacy migration.
  - App: 2 CPU / 2 GiB, planned `slots=1 backgroundLimit=1`.
  - Database: 1.5 GiB until listening, then lowered live to 768 MiB, as on phases 1 and 2.
    Default `SANDBOX_MEMORY_BUDGET_MIB`.
  - Probes, guard, egress block and the measurement-only claim triggers are as on phase 2. The
    asset-sync backfill was parked at listen + 3,580 s (base + 3,530 s).
- **Demo stopped:** the demo app and its database were down from 02:47 to 05:49 UTC. They were
  started again afterwards (database first) and both report healthy.
- **Other tenants' CPU:** 0.47 cores in the migration (base 0.32), 0.35 in the drain (base 0.53),
  0.39 in the steady window (base 1.02) and 0.33–0.39 in the probe windows (base 0.32–0.39).
- **Restart:** the app was restarted once before sanity, as on phases 1 and 2. Idle containers held
  both images on the host from upload to cleanup, so the image cleanup that hit phase 2 did not recur.

## Failures

- **Provider asset syncs** fail with egress blocked, as on phase 2: 3,454 in the drain, each recorded
  as a failed `script_run` row. No workflow execution failed (base had one, from its abrupt stop).
- **V10 migration** still needs the database at 1.5 GiB. It was not retried at 768 MiB.
- **Local image build (no measurement impact).** The app image's server build ran the 4 GiB Colima
  VM out of memory twice. The first time, another checkout's tests had run seconds earlier; the
  second time, nothing else was running.
  - **Cause:** `dockerd` had grown to 1.05 GB RSS, and the build's `bun` reached 1.4 GB.
  - **Damage:** the OOM killer also took the guest's `sshd` and `dnsmasq`. That broke the Mac-side
    Docker socket and the VM's DNS for every checkout.
  - **Fix:** the socket was forwarded again through Lima's SSH master and `dnsmasq` restarted.
    `dockerd` was restarted while the VM had no containers. The third build passed with at least
    1.3 GB available.
  - **Still open:** `dockerd` was back at 741 MB after that one build, so the next build can OOM the
    VM again.
