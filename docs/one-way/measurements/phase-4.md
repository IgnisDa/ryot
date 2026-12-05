# Phase 4 Measurements: Intake and Follow-ups

Measured on 3 Dec at `8b84c57bb5` on the measurement host. That head is phase 4 (one import pipeline,
`data-json` as a kernel source, shared record decoders) plus three follow-ups:

- **Sandbox fairness floor:** background runs get a slot at least every 30 s.
- **24 h auto-decline:** unanswered write confirmations are declined.
- **Cron partial indexes:** for `script_run` pin clearing and the `workflow_execution` root query.

The base is the phase 3 head `8f95f1b979`, measured earlier on 3 Dec on the same host and dataset
(`phase-3.md`, commit `4a45724b70`). The base was not rerun; see the verdict. The head ran twice, with
the full campaign each time (restore, migration, drain, cron window, probes), on the same images.
Aggregates only.

## Verdict

**Blocked on the fold drain.** The last successful fold came 14.1% and 15.7% later than on the base in
the two head runs. The cause is not attributed: nothing on the fold path changed, and the extra time
is database latency on unchanged statements. A base rerun was started to tell a phase 4 cost from a
low phase 3 sample, but could not be completed (below). Migration and warm writes pass. No probe saw
a failure, timeout or refusal.

| Gate metric                                            | Base `8f95f1b979` | Head run 1 | Head run 2 | Change (run 1 / run 2) | Verdict                                           |
| ------------------------------------------------------ | ----------------: | ---------: | ---------: | ---------------------: | ------------------------------------------------- |
| Warm-write p50, owner (geomean, 5)                     |                 – |          – |          – |          +3.7% / −0.4% | Pass                                              |
| Warm-write p50, median user (geomean, 5)               |                 – |          – |          – |          +3.6% / +3.8% | Pass                                              |
| Warm-write p50, four users (geomean, 23)               |                 – |          – |          – |          +1.7% / +5.3% | Pass; run 2 explained (below)                     |
| Warm-write p50, per scenario                           |                 – |          – |          – |             see tables | Owner and median pass; four users flagged (below) |
| Fold drain, 1 slot (last successful fold)              |           4,227 s |    4,822 s |    4,892 s |        +14.1% / +15.7% | **Blocked**                                       |
| Migration until listening (DB at 1.5 GiB)              |           1,372 s |    1,267 s |    1,315 s |          −7.7% / −4.2% | Pass                                              |
| Failed interactive folds, refusals, statement timeouts |         0 / 0 / 0 |  0 / 0 / 0 |  0 / 0 / 0 |                      – | Pass                                              |

- **Fold drain, +14.1% and +15.7%.**
  - **Two parts:** about 5% more successful folds (3,045 and 3,050 against 2,896) and 8.5–9.9% more
    time per fold (1.584 and 1.604 s against 1.460 s).
  - **Same host load:** other tenants averaged 0.36 and 0.35 cores, against 0.35 on base. The app used
    1.01 and 1.00 cores against 1.05.
  - **Same fold work:** fold attempts used 3,948 and 3,906 s of the slot, against 3,369 s. That came
    from more folds and slower SQL; sandbox admission for folds was unchanged (p50 0.05–0.07 s).
    RyotQL SQL under folds took 1,948 and 1,966 s against 1,495 s, on 2% more calls.
  - **Database:** it used 1,498 and 1,550 CPU-s against 1,207. The SQL slowdown is spread across
    unchanged fold read statements (the materialized RyotQL query: 62.6 → 80.5 ms per call). The
    largest single change is the provider-asset-sync batch read, with its query ID unchanged:
    `entity_provider_asset_sync join entity` took 893 and 871 s for 16–17 calls, against 315 s for
    14 calls.
  - **No phase 4 code on the path:** `8f95f1b979..8b84c57bb5` changes no fold, derived-state, RyotQL
    or asset-sync code. The only sandbox change, the fairness floor, cannot act in the drain, where
    every waiter is background and there is one slot. The cron migration touches only `script_run`
    and `workflow_execution` indexes, and the row counts after the drain are identical.
  - **Phase 3 may be the low sample:** the asset-sync read cost 47 s per call on phase 2, 22 s on
    phase 3 and 51–56 s here. The drain moved with it: 5,481 s on phase 2, 4,227 s on phase 3. Phase
    3 also completed the fewest folds (phase 2: 3,167). Against phase 2, this head is 12.0% and 10.7%
    faster.
  - **Not confirmed:** the base rerun that would separate these was not done. Its image build was
    deferred twice by another checkout's test containers, and then the laptop's Colima VM stopped
    50 s into the build (Failures).
- **Warm writes.** All three window geomeans are within +5.3%. The two head runs disagree scenario by
  scenario: at 20 samples a single run moves a scenario by ±20% here.
  - **Owner:** no scenario is over +10% in either run.
  - **Median user:** run 1 has `progress-log:show-short` +13.2% and `review-delete:movie-short` +11.8%.
    Run 2 has `progress-log:show-long` +23.5%. None is over +10% in both runs.
  - **Four users:** 8 of 23 scenarios are over +10% in each run (phase 3 against phase 2: 7 of 23,
    largest +62.1%). The run 2 geomean, +5.3%, is in the explained band; run 1 is +1.7% and the two
    runs together +3.5%. Five scenarios are over +10% in both runs. Three are `review-delete:movie-short`,
    for ranks 0, 1 and 3 (+12.8% to +54.2%; rank 2 is +19.5% / +7.8%). That scenario's owner and
    median runs are within ±12%, and its single-user statements per write are unchanged (100).
    Treat it as a lead for the next run, not a confirmed regression.

## Requested checks

### Cron window

| Metric (15-min steady window)             | Phase 3 base        | Head run 1         | Head run 2         |
| ----------------------------------------- | ------------------- | ------------------ | ------------------ |
| All statements                            | 252, 1,188 ms       | 252, 786 ms        | 252, 848 ms        |
| `workflow_execution` root query (3 calls) | 230 ms (77 ms each) | 0.1 ms             | 0.1 ms             |
| `script_run` pin clearing (3 calls)       | 152 ms (51 ms each) | 97 ms (32 ms each) | 90 ms (30 ms each) |
| Pin clearing max per call                 | 57 ms               | 39 ms              | 33 ms              |
| Completed asset-sync workflow executions  | 3,454               | 3,101              | 3,472              |
| Other tenants' CPU                        | 0.39 cores          | 0.35 cores         | 0.39 cores         |

- **Root query: fixed.** The partial index answers it in 0.1 ms per window.
- **Pin clearing: about 40% cheaper, not gone.** It still costs 30–32 ms per call with 3,100–3,500
  failed asset-sync `script_run` rows.

### Fairness (four-user probe)

| Metric                                        | Phase 2                 | Phase 3                | Head run 1              | Head run 2              |
| --------------------------------------------- | ----------------------- | ---------------------- | ----------------------- | ----------------------- |
| Longest background sandbox admission wait     | 689.5 s                 | 740.7 s                | 62.4 s                  | 63.5 s                  |
| Background admission wait p95                 | 4.3 s                   | 3.6 s                  | 42.0 s                  | 53.1 s                  |
| `script-run` job claim wait p50 / p95 / max   | 946 / 1,035 / 1,060 s   | 908 / 961 / 977 s      | 963 / 1,002 / 1,020 s   | 970 / 1,015 / 1,025 s   |
| `script-run` jobs claimed in the probe        | 375                     | 432                    | 367                     | 390                     |
| Background fold claim wait max                | 683 s                   | 741 s                  | 144 s                   | 228 s                   |
| After-hook runs queued at probe end / at stop | 310 / 272               | 257 / 218              | 309 / 279               | 303 / 278               |
| Interactive `reserveRun` p50 / p95 / max      | 575 / 2,716 / 11,103 ms | 571 / 2,623 / 9,850 ms | 587 / 2,925 / 11,526 ms | 638 / 2,939 / 13,251 ms |

- **Sandbox admission is fair now.** No background run waited more than about 63 s for a slot, against
  741 s on phase 3. Background fold claims waited at most 144–228 s, against 741 s.
- **After-hook jobs still wait about 16 minutes to be claimed.** `script-run` claim waits are
  unchanged (max 1,020–1,025 s against 977 s), and 303–309 were still queued at the end of the probe.
  The floor gives a waiting background run a slot every 30 s, but the four users' interactive load
  keeps the job queue's backlog. Draining it needs more background throughput, not just admission
  order.
- **Interactive cost:** p50 +2.7% and +11.7%, p95 +11.5% and +12.0% against phase 3. That is the
  expected price of the floor; the four-user warm-write geomean is +1.7% and +5.3%.

### Owner `review-delete:show-long`

| Run        | Probe p50 | Probe p95 | Server p50 | Fold p50 | Fold max |
| ---------- | --------: | --------: | ---------: | -------: | -------: |
| Phase 2    |  1,111 ms |  1,677 ms |   1,091 ms |   760 ms | 4,076 ms |
| Phase 3    |  1,303 ms |  6,801 ms |   1,346 ms | 1,032 ms | 4,890 ms |
| Head run 1 |  1,386 ms |  1,982 ms |   1,373 ms | 1,007 ms | 2,958 ms |
| Head run 2 |  1,122 ms |  1,462 ms |   1,092 ms |   783 ms | 1,875 ms |

- **Run 1: it persists.** p50 is +24.8% over phase 2 and p95 +18.2%, again in the fold (1,007 ms
  against 760 ms).
- **Run 2: it does not.** p50 is +1.0% over phase 2 and p95 −12.8%, with the fold at 783 ms.
- **Reading:** the phase 3 p95 tail (6,801 ms) is gone in both runs. The p50 moves by 24% between two
  runs of the same code, so this scenario's single-run p50 is not a reliable signal at 20 samples.
  Run 1 is more than 10% over phase 2.

## Background execution

| Metric                                       | Base           | Head run 1     | Head run 2     |
| -------------------------------------------- | -------------- | -------------- | -------------- |
| Migration until listening (DB at 1.5 GiB)    | 1,372 s        | 1,267 s        | 1,315 s        |
| Legacy phases sum / descriptions → Markdown  | 753 / 238 s    | 636 / 119 s    | 667 / 142 s    |
| Whole queue drained after listening          | 4,241 s        | 4,827 s        | 4,897 s        |
| Rebuild markers max / peak due jobs          | 118 / 2,744    | 118 / 2,734    | 118 / 2,739    |
| Fold jobs claimed in drain                   | 2,891          | 3,048          | 3,058          |
| Successful folds / fold error spans in drain | 2,896 / 1      | 3,045 / 8      | 3,050 / 9      |
| Sandbox attempt p50 / p95 (all attempts)     | 206 / 1,942 ms | 257 / 2,301 ms | 239 / 2,207 ms |
| Asset-sync batch read (calls, total)         | 14, 315 s      | 16, 893 s      | 17, 871 s      |
| Database CPU in drain                        | 1,207 CPU-s    | 1,498 CPU-s    | 1,550 CPU-s    |

- **Fold error spans** are sandbox attempts that failed and were retried; no fold job failed, and no
  interactive fold failed. Phase 2 had 13, phase 3 had 1.
- **Migration** is faster in both runs. The legacy "descriptions → Markdown" phase, which made
  phase 3 6.3% slower than phase 2, is back to 119–142 s.

## Warm writes per scenario

Probe round-trip in ms, 20 samples per scenario. Base is phase 3.

#### Owner

| Scenario                    | Rank | Base p50 | Run 1 p50 | Run 2 p50 |     Run 1 |     Run 2 | Base p95 |  Run 1 p95 |  Run 2 p95 |
| --------------------------- | ---: | -------: | --------: | --------: | --------: | --------: | -------: | ---------: | ---------: |
| `progress-log:movie-short`  |    0 |      982 |       993 |     1,025 |     +1.1% |     +4.4% |    1,196 |      1,500 |      1,195 |
| `progress-log:show-long`    |    0 |    1,980 |     2,123 |     2,018 |     +7.2% |     +1.9% |    3,949 |      4,545 |      3,836 |
| `progress-log:show-short`   |    0 |    1,656 |     1,745 |     1,756 |     +5.4% |     +6.0% |    2,353 |      3,448 |      2,019 |
| `review-delete:movie-short` |    0 |      601 |       593 |       606 |     −1.3% |     +0.8% |    1,010 |        829 |        652 |
| `review-delete:show-long`   |    0 |    1,303 |     1,386 |     1,122 |     +6.4% |    −13.9% |    6,801 |      1,982 |      1,462 |
| **Geomean**                 |      |          |           |           | **+3.7%** | **−0.4%** |          | p95 −12.7% | p95 −35.1% |

Over +10%: run 1 0 of 5, run 2 0 of 5; in both runs: none.

#### Median user (rank 20 of 40)

| Scenario                    | Rank | Base p50 | Run 1 p50 | Run 2 p50 |     Run 1 |     Run 2 | Base p95 | Run 1 p95 |  Run 2 p95 |
| --------------------------- | ---: | -------: | --------: | --------: | --------: | --------: | -------: | --------: | ---------: |
| `progress-log:movie-short`  |   20 |      938 |       983 |       971 |     +4.8% |     +3.5% |    1,534 |     1,341 |      1,179 |
| `progress-log:show-long`    |   20 |    1,650 |     1,652 |     2,038 |     +0.1% |    +23.5% |    3,204 |     3,191 |      3,197 |
| `progress-log:show-short`   |   20 |    1,788 |     2,024 |     1,722 |    +13.2% |     −3.7% |    2,625 |     3,723 |      2,416 |
| `review-delete:movie-short` |   20 |      570 |       637 |       612 |    +11.8% |     +7.4% |      865 |       947 |        795 |
| `review-delete:show-long`   |   20 |    1,196 |     1,073 |     1,092 |    −10.3% |     −8.7% |    1,637 |     1,622 |      1,398 |
| **Geomean**                 |      |          |           |           | **+3.6%** | **+3.8%** |          | p95 +6.0% | p95 −11.1% |

Over +10%: run 1 2 of 5, run 2 1 of 5; in both runs: none.

#### Four users

| Scenario                      | Rank | Base p50 | Run 1 p50 | Run 2 p50 |     Run 1 |     Run 2 | Base p95 | Run 1 p95 | Run 2 p95 |
| ----------------------------- | ---: | -------: | --------: | --------: | --------: | --------: | -------: | --------: | --------: |
| `progress-log:movie-short`    |    0 |    3,116 |     2,791 |     3,199 |    −10.4% |     +2.7% |    4,057 |     3,332 |     5,337 |
| `progress-log:show-long`      |    0 |    6,917 |     6,084 |     6,732 |    −12.0% |     −2.7% |    9,736 |    10,654 |    10,904 |
| `progress-log:show-short`     |    0 |    5,117 |     5,274 |     6,631 |     +3.1% |    +29.6% |    9,739 |     9,300 |    11,750 |
| `review-delete:movie-short`   |    0 |    1,602 |     1,999 |     1,807 |    +24.8% |    +12.8% |    2,361 |     4,394 |     2,410 |
| `review-delete:show-long`     |    0 |    3,341 |     2,952 |     3,489 |    −11.6% |     +4.4% |    5,966 |     4,400 |     6,733 |
| `progress-log:movie-short`    |    1 |    2,145 |     2,401 |     2,233 |    +11.9% |     +4.1% |    6,621 |     3,582 |     3,221 |
| `progress-log:show-long`      |    1 |    2,320 |     2,758 |     3,894 |    +18.9% |    +67.8% |    5,339 |     6,607 |     7,530 |
| `progress-log:show-short`     |    1 |    2,588 |     2,030 |     1,896 |    −21.6% |    −26.7% |    4,511 |     5,683 |     2,797 |
| `review-delete:movie-short`   |    1 |    2,501 |     3,857 |     3,218 |    +54.2% |    +28.7% |    4,828 |     4,753 |     5,245 |
| `workout-save:exercise-long`  |    1 |    5,325 |     8,693 |     4,816 |    +63.2% |     −9.6% |   13,541 |    18,810 |     8,006 |
| `workout-save:exercise-short` |    1 |    8,615 |     9,380 |     7,025 |     +8.9% |    −18.5% |   11,840 |    15,881 |    10,994 |
| `workout-save:repeat-latest`  |    1 |    6,557 |     8,957 |     7,472 |    +36.6% |    +14.0% |   14,855 |    12,357 |    16,947 |
| `progress-log:movie-short`    |    2 |    3,263 |     2,750 |     3,424 |    −15.7% |     +4.9% |    3,662 |     3,487 |     8,314 |
| `progress-log:show-long`      |    2 |    7,654 |     5,129 |     5,528 |    −33.0% |    −27.8% |   10,345 |     9,413 |     9,095 |
| `progress-log:show-short`     |    2 |    6,624 |     5,603 |     6,928 |    −15.4% |     +4.6% |    8,126 |     8,999 |    11,180 |
| `review-delete:movie-short`   |    2 |    1,688 |     2,017 |     1,819 |    +19.5% |     +7.8% |    2,382 |     4,346 |     2,355 |
| `review-delete:show-long`     |    2 |    3,113 |     3,020 |     3,255 |     −3.0% |     +4.6% |    6,058 |     4,567 |     5,789 |
| `progress-log:movie-short`    |    3 |    3,107 |     2,668 |     3,534 |    −14.1% |    +13.7% |    4,333 |     3,319 |     8,984 |
| `progress-log:music-long`     |    3 |    5,772 |     5,265 |     6,815 |     −8.8% |    +18.1% |    8,194 |    11,939 |    10,674 |
| `progress-log:show-long`      |    3 |    6,427 |     5,057 |     6,875 |    −21.3% |     +7.0% |   10,261 |    13,582 |    12,794 |
| `progress-log:show-short`     |    3 |    2,639 |     2,889 |     2,861 |     +9.5% |     +8.4% |    6,400 |     5,096 |     7,703 |
| `review-delete:movie-short`   |    3 |    1,632 |     1,926 |     1,850 |    +18.0% |    +13.4% |    2,329 |     4,074 |     2,417 |
| `review-delete:show-long`     |    3 |    3,281 |     3,149 |     3,250 |     −4.0% |     −0.9% |    5,628 |     4,385 |     6,420 |
| **Geomean**                   |      |          |           |           | **+1.7%** | **+5.3%** |          | p95 +5.2% | p95 +9.1% |

Over +10%: run 1 8 of 23, run 2 8 of 23; in both runs: `review-delete:movie-short` rank 0, `progress-log:show-long` rank 1, `review-delete:movie-short` rank 1, `workout-save:repeat-latest` rank 1, `review-delete:movie-short` rank 3.

## Other measurements

| Metric                                     | Base                      | Head run 1                | Head run 2                |
| ------------------------------------------ | ------------------------- | ------------------------- | ------------------------- |
| App container peak (cgroup)                | 865 MiB                   | 898 MiB                   | 888 MiB                   |
| App peak since start during drain          | 981 MiB                   | 1,006 MiB                 | 1,009 MiB                 |
| Sandbox RSS max, drain / four users        | 148 / 121 MiB             | 156 / 127 MiB             | 149 / 125 MiB             |
| Library-check (118 reads, geomean vs base) | –                         | p50 −1.4%, p95 +3.3%      | p50 +6.1%, p95 +8.5%      |
| Page load, 11 reads in parallel (1 sample) | 2,605 ms                  | 2,544 ms                  | 2,474 ms                  |
| Derived state after drain                  | 35,046 / 13,749 / 128,001 | 35,046 / 13,749 / 128,001 | 35,046 / 13,749 / 128,001 |

Derived state is relationship values, values with a sort key, and rollup rows. All probes passed in
both runs: sanity, library-check, owner, median user (rank 20 of 40) and four users. The four
comic-book reads answer `source-unavailable` on every side, as before.

## Conditions

- **Host and dataset:** `file2.sql` (sha256 prefix `2ff92d43`), migrated by the legacy migration.
  - App: 2 CPU / 2 GiB, planned `slots=1 backgroundLimit=1`.
  - Database: 1.5 GiB until listening, then lowered live to 768 MiB, as on phases 1–3.
  - Probes, guard, egress block, claim triggers and the driver are unchanged from phase 3 except the
    image tag. The asset-sync backfill was parked at listen + 3,580 s in both runs, as on phase 3.
- **Other tenants' CPU:** 0.39 and 0.37 cores in the migration (base 0.47), 0.36 and 0.35 in the
  drain (base 0.35), 0.35 and 0.39 in the steady window (base 0.39), 0.29–0.37 in the probe windows
  (base 0.33–0.39).
- **Runs:** run 1 06:43–09:46 UTC, run 2 10:17–13:24 UTC. Before run 2 the database was dropped and
  restored from the dump; the app was restarted once before sanity in each run, as on earlier phases.
- **Demo stopped:** the demo app and its database were down from 06:44 to 14:10 UTC and are healthy
  again (database first). In run 1 they stopped 56 s after the driver started, during the restore,
  because the first stop command's SSH connection was reset. The migration and every window after it
  ran with the demo down.

## Failures

- **Provider asset syncs** fail with egress blocked, as on phases 2 and 3: 3,101 and 3,472 in the
  drain. Run 2's drain ended with 102 failed rows not yet cleaned up (run 1 and phase 3: 2); they are
  the same failure, not a new kind.
- **`ImportsService.startImportRun`** error spans: 12 in each drain, as on phases 2 and 3.
- **Base rerun not done.**
  - **Build deferred twice:** the base image build (`8f95f1b979`) yielded to another checkout's
    test containers twice, as the laptop rules require. The 1-minute load reached 27.
  - **VM stopped:** at 14:08 UTC, 50 s into the third attempt, the laptop's Colima VM stopped and the
    Docker socket went away. Colima reports `Stopped`. Whether the build ran it out of memory or it
    was stopped from outside is not known.
  - **Left alone:** Colima was not restarted, because other checkouts share it.
- **V10 migration** still needs the database at 1.5 GiB; not retried at 768 MiB.
