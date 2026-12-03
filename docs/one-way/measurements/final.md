# Final Measurements: Paired Base and Head

Measured on 3 Dec on the measurement host as one paired session. Both sides ran the full campaign back to back
under the same conditions: restore of `file2.sql`, migration, fold drain, steady cron window, then the sanity,
library-check, owner, median-user and four-user probes.

- **Base:** `8f95f1b979`, the phase 3 head, 15:24–18:22 UTC.
- **Head:** `c6db2865fb`, the final `one-way` head, 18:22–21:25 UTC. It contains phase 4, phase 5 (plugin API),
  6b (plugin backend DRY), the fairness floor, the 24 h confirmation auto-decline, the cron index fixes and the
  pin-clearing fix.

This replaces the phase 4 comparison against phase 3's single, earlier sample. Aggregates only.

## Verdict

**Blocked on warm writes under four users.** The four-user p50 geomean is 13.3% slower, with 14 of 23 scenarios
over +10%. Per scenario, the owner's and median user's `review-delete:show-long` and the owner's
`progress-log:show-long` are also over +10%. The fold drain is 6.5% slower, in the explained band. Migration passes.
No probe saw a failure, timeout or refusal.

| Gate metric                                            | Base `8f95f1b979` | Head `c6db2865fb` |          Change | Verdict           |
| ------------------------------------------------------ | ----------------: | ----------------: | --------------: | ----------------- |
| Warm-write p50, owner (geomean, 5)                     |                 – |                 – |           +5.6% | Explained (below) |
| Warm-write p50, owner, per scenario                    |                 – |                 – |   2 of 5 > +10% | **Blocked**       |
| Warm-write p50, median user (geomean, 5)               |                 – |                 – |           +3.4% | Pass              |
| Warm-write p50, median user, per scenario              |                 – |                 – |   1 of 5 > +10% | **Blocked**       |
| Warm-write p50, four users (geomean, 23)               |                 – |                 – |          +13.3% | **Blocked**       |
| Warm-write p50, four users, per scenario               |                 – |                 – | 14 of 23 > +10% | **Blocked**       |
| Fold drain, 1 slot (last successful fold)              |           4,276 s |           4,553 s |           +6.5% | Explained (below) |
| Migration until listening (DB at 1.5 GiB)              |           1,285 s |           1,327 s |           +3.3% | Pass              |
| Failed interactive folds, refusals, statement timeouts |         0 / 0 / 0 |         0 / 0 / 0 |               – | Pass              |

### Cause: every compiled plugin script carries the contract RyotQL schema graph

Head scripts spend about 30 ms more guest time per sandbox attempt, with host calls and SQL unchanged. One slot
serves every write's operation and fold, so under four users the longer attempts lengthen every interactive
slot wait.

| Guest-only time per attempt, p50 (host calls excluded) |   Base |   Head | Host-call time, base / head |
| ------------------------------------------------------ | -----: | -----: | --------------------------- |
| Owner window                                           | 128 ms | 159 ms | 204 / 198 s                 |
| Median-user window                                     | 124 ms | 155 ms | 146 / 142 s                 |
| Four-user window                                       | 149 ms | 179 ms | 766 / 732 s                 |
| Fold drain                                             | 181 ms | 251 ms | 2,537 / 2,567 s             |

- **Code path:** phase 5c (`ad721e8edd`, "one import path per environment") changed where plugin scripts get
  `executeRyotqlRecipe`.
  - **Base:** from `@ryot-app/plugin-backend-sdk/ryotql`, a sandbox runtime external that the snapshot provides.
  - **Head:** from `@ryot-app/plugin-backend-sdk/core`, which the compiler bundles into each script.
  - **What gets bundled:** `core/ryotql.ts` also defines
    `executeRyotqlArgsSchema = Schema.Tuple([PluginExecutionRequest])` at top level, with a value import of
    `@ryot-app/contract/modules/ryotql/request`. The bundle keeps that construction and the whole contract RyotQL
    request, AST and app-schema graph it reaches.
  - **Every attempt pays:** the extra guest time is about the same per attempt across folds, operations and
    asset syncs. That fits evaluating the larger module on each attempt; per-attempt module caching was not
    inspected.
- **Evidence in the shipped archives** (`plugins/ryot/*.zip` in the two app images):

  | Compiled module                                                 |     Base |     Head |
  | --------------------------------------------------------------- | -------: | -------: |
  | `media-fold.sandbox.ts`                                         | 328.6 KB | 435.7 KB |
  | fitness `exercise-records.sandbox.ts`                           | 179.6 KB | 286.7 KB |
  | media automations, median of 11                                 | 104.4 KB | 251.6 KB |
  | media operations, median of 13                                  | 159.3 KB | 275.5 KB |
  | media providers, median (144 per-operation → 55 merged modules) |  68.3 KB | 102.2 KB |
  - **Imports:** base `media-fold` imported `plugin-backend-sdk/ryotql` and `plugin-backend-sdk/effect` as
    externals. Head imports only `effect`, `plugin-kit/effect` and `plugin-kit/ryotql`.
  - **Declarations:** head adds about 170 top-level declarations, among them `AppSchema*`, `Filter*`,
    `DataRecord*`, `Controls` and RyotQL AST schemas. Several are second copies next to the external runtime
    (`AggregateOutput$1`, `CorrelatedQuerySet$1`, `ExistsExpression$1`).
  - **Snapshots:** the V8 snapshots grew too (core 7.33 → 7.61 MB, data +1.9%, full +1.4%). That adds a smaller
    fixed cost per isolate.

- **Not phase 4 or the fairness floor:** today's base matches both phase 4 head runs at four users (geomean −2.6%
  and +0.8%), and today's head is 16.4% and 12.4% slower than those runs. Guest p50 at four users was 142–149 ms on
  phase 4 and today's base, and 179 ms on head. The regression is in `8b84c57bb5..c6db2865fb` (phases 5 and 6b).
- **Not the database or the host:** database CPU in the drain is 1,228 against 1,225 CPU-s. RyotQL SQL under the
  drain is 1,541 against 1,528 s. Statements per write are unchanged for the owner and median user. Other tenants
  averaged 0.33–0.39 cores on both sides (Conditions).
- **The fold body is not the cause:** `media-fold` moved from `defineScript` + `foldSubjects` to `defineFold`
  (phase 5a). Its decode, load, update and encode steps are identical.
- **Not attributed:** why the two `show-long` scenarios pay more than a fixed per-attempt cost (fold p50 +140 to
  +247 ms; movie folds +10 ms). That needs a guest CPU profile of `media-fold` on show subjects; larger module
  evaluation and heap pressure are candidates, not shown.

## Requested checks

### 1. Fold drain

| Metric                               |           Base |           Head |             Change |
| ------------------------------------ | -------------: | -------------: | -----------------: |
| Last successful fold after listening |        4,276 s |        4,553 s |              +6.5% |
| Whole queue drained after listening  |        4,344 s |        4,565 s |              +5.1% |
| Fold jobs claimed in the drain       |          2,879 |          2,917 |              +1.3% |
| Successful folds / fold error spans  |      2,879 / 1 |      2,916 / 2 |                    |
| Time per successful fold             |        1.485 s |        1.561 s |              +5.1% |
| Fold sandbox attempts, slot time     | 2,316, 3,403 s | 2,319, 3,535 s |              +3.9% |
| Asset-sync attempts, slot time       |   3,420, 563 s |   3,344, 757 s | +37.6% per attempt |
| Guest-only time, all attempts        |        1,432 s |        1,731 s |             +20.8% |
| `executeRyotQLSql` under the drain   |        1,541 s |        1,528 s |              −0.9% |
| Database CPU in the drain            |    1,228 CPU-s |    1,225 CPU-s |              −0.2% |
| Other tenants' CPU in the drain      |     0.33 cores |     0.37 cores |                    |

- **+6.5%: same cause as warm writes.** `SandboxExecutor.run` is +433 s, while RyotQL and SQL time are flat or
  lower.
- **Asset syncs pay most per attempt.** Each failing provider asset sync now loads the merged provider module (all
  of a provider's operations), not one operation's module.
- **Error spans:** the extra fold error span is a second sandbox attempt that hit the 30 s limit and was retried
  (+30 s of slot time). No fold job failed.
- **Phase 3's 4,227 s** was within 1.2% of today's base (4,276 s). The earlier +14–16% for phase 4 was mostly
  between-session drift.

### 2. Four-user `review-delete:movie-short`

| Rank | Phase 3 | Phase 4 run 1 / run 2 | Base today | Head today | Head vs base |
| ---: | ------: | --------------------: | ---------: | ---------: | -----------: |
|    0 |   1,602 |         1,999 / 1,807 |      1,958 |      1,933 |        −1.3% |
|    1 |   2,501 |         3,857 / 3,218 |      3,121 |      3,566 |       +14.3% |
|    2 |   1,688 |         2,017 / 1,819 |      1,839 |      1,892 |        +2.9% |
|    3 |   1,632 |         1,926 / 1,850 |      1,751 |      1,965 |       +12.2% |

- **The phase 4 lead was host drift, not phase 4.** Today's base, which is phase 3's code, sits at phase 4's
  levels for ranks 0, 2 and 3.
- **Head against base is mixed** (−1.3% to +14.3%), in line with the general four-user regression above, not
  specific to this scenario.

### 3. Owner `review-delete:show-long`

| Run             |        Probe p50 |        Probe p95 |       Server p50 |       Fold p50 | SQL p50 |
| --------------- | ---------------: | ---------------: | ---------------: | -------------: | ------: |
| Phase 2         |         1,111 ms |         1,677 ms |         1,091 ms |         760 ms |       – |
| Phase 3         |         1,303 ms |         6,801 ms |         1,346 ms |       1,032 ms |       – |
| Phase 4 run 1/2 | 1,386 / 1,122 ms | 1,982 / 1,462 ms | 1,373 / 1,092 ms | 1,007 / 783 ms |       – |
| Base today      |         1,134 ms |         1,466 ms |         1,136 ms |         837 ms |   39 ms |
| Head today      |         1,346 ms |         2,538 ms |         1,335 ms |         977 ms |   46 ms |

- **Head is +18.7% p50 and +73.1% p95 against today's base**, with the extra time in the fold (+140 ms p50) and
  SQL nearly flat.
- **The median user shows the same:** +21.7% (1,058 → 1,288 ms), fold p50 749 → 931 ms. Base phase 3 code today
  equals phase 2's value, so phase 3's +17.3% was a sample artefact, and head's +18–22% is the phase 5/6b cost
  above.

### 4. Cron window (15 min steady)

| Metric                                       | Base                          | Head                           |
| -------------------------------------------- | ----------------------------- | ------------------------------ |
| All statements                               | 246, 3,848 ms                 | 246, 1,896 ms                  |
| `workflow_execution` root query (3 calls)    | 175.4 ms (max 72.8)           | 0.2 ms                         |
| `script_run` pin clearing (3 calls)          | 61.6 ms (20.5 each, max 31.0) | 138.2 ms (46.1 each, max 95.4) |
| Rows cleared by pin clearing                 | 300                           | 300                            |
| `sandbox_script` content-hash read (3 calls) | 2,731.6 ms                    | 996.5 ms                       |
| Completed asset-sync workflows               | 3,420                         | 3,344                          |
| Other tenants' CPU                           | 0.35 cores                    | 0.39 cores                     |

- **Root query: fixed.** 0.2 ms per window, as on phase 4 (0.1 ms).
- **Pin clearing is not near zero: it had real work.** In every window it cleared 100 runs per call (300 rows).
  After the drain, about 3,300 failed asset-sync `script_run` rows hold expired pins. `c6db2865fb` targets the
  case with nothing to clear, which this window never reaches.
  - **Costlier with work to do:** head's lock-then-update-by-key form (`FOR UPDATE` on the candidates, then
    `id = any(array(...))`) costs 46 ms per call, against base's 21 ms and phase 4's 30–32 ms.
  - **Not measured:** its no-op cost.
- **Content-hash read:** this kernel-script lookup took 0.3–0.9 s per call on both sides today. Phases 3 and 4
  measured 9–11 ms per call. It is not a code change between the sides (base is the slower one). It inflates both
  window totals.

### 5. Fairness (four-user probe)

| Metric                                        | Base                    | Head                    |
| --------------------------------------------- | ----------------------- | ----------------------- |
| Longest background sandbox admission wait     | 888.9 s (after-hook)    | 62.7 s (after-hook)     |
| Background admission wait p50 / p95           | 0.09 / 5.4 s            | 0.13 / 58.0 s           |
| `script-run` claim wait p50 / p95 / max       | 1,049 / 1,119 / 1,144 s | 1,069 / 1,115 / 1,171 s |
| `script-run` jobs claimed in the probe        | 385                     | 357                     |
| Background fold claim wait p95 / max          | 783 / 804 s             | 162 / 284 s             |
| After-hook runs queued at probe end / at stop | 310 / 275               | 343 / 323               |
| Interactive `reserveRun` p50 / p95 / max      | 650 / 2,795 / 10,831 ms | 742 / 3,091 / 15,892 ms |

- **The floor works for admission.** No background run waited more than 63 s for a slot, against 889 s on base.
  Background folds were claimed within 284 s, against 804 s.
- **After-hook jobs still wait about 18 minutes to be claimed,** and the backlog at the end is larger on head
  (343 against 310). The floor orders admission; it does not add background throughput, and head's longer
  attempts lower throughput further.
- **Interactive p50 +14.1%, p95 +10.6%.** This is mostly the longer guest time per attempt, not the floor.
  Phase 4's head had the floor and today's base matches it at four users.

### 6. Memory

| Metric                                 |          Base |          Head |
| -------------------------------------- | ------------: | ------------: |
| App container peak (cgroup, at stop)   |       867 MiB |       847 MiB |
| App peak since start, during the drain |       995 MiB |       989 MiB |
| Sandbox RSS max, drain / four users    | 151 / 123 MiB | 157 / 127 MiB |
| Database peak during migration         |     1,536 MiB |     1,536 MiB |

Memory is flat. The larger modules raise sandbox RSS by 4–6 MiB at the maximum.

## Background execution

| Metric                                      | Base             | Head             |
| ------------------------------------------- | ---------------- | ---------------- |
| Migration until listening (DB at 1.5 GiB)   | 1,285 s          | 1,327 s          |
| Legacy phases sum / descriptions → Markdown | 659 / 126 s      | 677 / 141 s      |
| Rebuild markers max / peak due jobs         | 118 / 2,868      | 118 / 2,730      |
| Sandbox attempt p50 / p95 (drain)           | 202 / 2,034 ms   | 295 / 2,198 ms   |
| Asset-sync backfill parked at               | listen + 3,564 s | listen + 3,578 s |

The migration took 42 s longer; 18 s of that is in the legacy phases, the rest in migration work the phase log
does not split. Other tenants were at 0.37 cores on both sides.

## Warm writes per scenario

Probe round-trip in ms, 20 samples per scenario. Over +10% is blocked; +5–10% is in the explained band.

#### Owner

| Scenario                    | Rank | Base p50 | Head p50 |     Change | Base p95 | Head p95 | p95 change |
| --------------------------- | ---: | -------: | -------: | ---------: | -------: | -------: | ---------: |
| `progress-log:movie-short`  |    0 |    1,288 |    1,148 |     −10.9% |    1,695 |    1,581 |      −6.7% |
| `progress-log:show-long`    |    0 |    1,917 |    2,233 | **+16.5%** |    2,180 |    4,784 |    +119.4% |
| `progress-log:show-short`   |    0 |    1,839 |    1,871 |      +1.7% |    4,063 |    2,569 |     −36.8% |
| `review-delete:movie-short` |    0 |      636 |      666 |      +4.7% |      814 |      894 |      +9.8% |
| `review-delete:show-long`   |    0 |    1,134 |    1,346 | **+18.7%** |    1,466 |    2,538 |     +73.1% |
| **Geomean**                 |      |          |          |  **+5.6%** |          |          | **+19.7%** |

#### Median user (rank 20 of 40)

| Scenario                    | Rank | Base p50 | Head p50 |     Change | Base p95 | Head p95 | p95 change |
| --------------------------- | ---: | -------: | -------: | ---------: | -------: | -------: | ---------: |
| `progress-log:movie-short`  |   20 |    1,223 |    1,061 |     −13.2% |    1,841 |    1,289 |     −30.0% |
| `progress-log:show-long`    |   20 |    1,782 |    1,936 |      +8.6% |    2,197 |    2,839 |     +29.2% |
| `progress-log:show-short`   |   20 |    1,809 |    1,883 |      +4.1% |    2,230 |    2,649 |     +18.8% |
| `review-delete:movie-short` |   20 |      616 |      609 |      −1.1% |      750 |      863 |     +15.1% |
| `review-delete:show-long`   |   20 |    1,058 |    1,288 | **+21.7%** |    2,542 |    1,800 |     −29.2% |
| **Geomean**                 |      |          |          |  **+3.4%** |          |          |  **−2.6%** |

Statements per write are unchanged in every owner and median scenario.

#### Four users

| Scenario                      | Rank | Base p50 | Head p50 |     Change | Base p95 | Head p95 | p95 change |
| ----------------------------- | ---: | -------: | -------: | ---------: | -------: | -------: | ---------: |
| `progress-log:movie-short`    |    0 |    2,749 |    3,828 | **+39.3%** |    3,571 |    8,252 |    +131.1% |
| `progress-log:show-long`      |    0 |    6,616 |    7,797 | **+17.9%** |   12,626 |   11,254 |     −10.9% |
| `progress-log:show-short`     |    0 |    5,690 |    7,561 | **+32.9%** |   10,457 |   12,080 |     +15.5% |
| `review-delete:movie-short`   |    0 |    1,958 |    1,933 |      −1.3% |    7,450 |    4,270 |     −42.7% |
| `review-delete:show-long`     |    0 |    3,244 |    3,537 |      +9.0% |    4,014 |    7,513 |     +87.2% |
| `progress-log:movie-short`    |    1 |    2,541 |    2,163 |     −14.9% |    6,633 |    3,381 |     −49.0% |
| `progress-log:show-long`      |    1 |    3,006 |    4,455 | **+48.2%** |    6,068 |    6,925 |     +14.1% |
| `progress-log:show-short`     |    1 |    2,006 |    2,159 |      +7.6% |    3,538 |    3,242 |      −8.4% |
| `review-delete:movie-short`   |    1 |    3,121 |    3,566 | **+14.3%** |    4,733 |    7,243 |     +53.0% |
| `workout-save:exercise-long`  |    1 |    5,553 |    6,908 | **+24.4%** |   13,822 |   10,522 |     −23.9% |
| `workout-save:exercise-short` |    1 |    8,483 |    9,377 | **+10.5%** |   12,992 |   14,164 |      +9.0% |
| `workout-save:repeat-latest`  |    1 |    9,324 |    8,424 |      −9.7% |   13,269 |   19,870 |     +49.7% |
| `progress-log:movie-short`    |    2 |    2,932 |    4,203 | **+43.3%** |    3,925 |    6,439 |     +64.1% |
| `progress-log:show-long`      |    2 |    5,468 |    8,546 | **+56.3%** |    9,745 |   13,427 |     +37.8% |
| `progress-log:show-short`     |    2 |    7,830 |    7,379 |      −5.8% |   10,906 |   13,246 |     +21.5% |
| `review-delete:movie-short`   |    2 |    1,839 |    1,892 |      +2.9% |    8,541 |    2,398 |     −71.9% |
| `review-delete:show-long`     |    2 |    3,331 |    3,700 | **+11.1%** |    5,338 |    9,581 |     +79.5% |
| `progress-log:movie-short`    |    3 |    3,029 |    3,599 | **+18.8%** |    3,648 |    7,936 |    +117.5% |
| `progress-log:music-long`     |    3 |    4,613 |    5,923 | **+28.4%** |   14,696 |   10,878 |     −26.0% |
| `progress-log:show-long`      |    3 |    6,790 |    7,282 |      +7.2% |   11,865 |   12,418 |      +4.7% |
| `progress-log:show-short`     |    3 |    3,754 |    2,999 |     −20.1% |    6,079 |    6,465 |      +6.3% |
| `review-delete:movie-short`   |    3 |    1,751 |    1,965 | **+12.2%** |   11,953 |    4,300 |     −64.0% |
| `review-delete:show-long`     |    3 |    3,352 |    3,716 | **+10.9%** |    5,313 |   10,834 |    +103.9% |
| **Geomean**                   |      |          |          | **+13.3%** |          |          |  **+7.0%** |

Under four users a single scenario still swings by ±20% between runs of the same code (phase 4). The geomean and
the 14 of 23 count are the signal; phase 3 against phase 2 had 7 of 23 over +10%.

## Other measurements

| Metric                                     | Base                      | Head                      |
| ------------------------------------------ | ------------------------- | ------------------------- |
| Library-check (118 reads, geomean vs base) | –                         | p50 −7.1%, p95 −11.0%     |
| Page load, 11 reads in parallel (1 sample) | 2,912 ms                  | 3,824 ms                  |
| Derived state after drain                  | 35,046 / 13,749 / 128,001 | 35,046 / 13,749 / 128,001 |

Library reads are not gated, and the page load is a single sample. Derived state is relationship values, values with a sort key,
and rollup rows. All probes passed on both sides: sanity, library-check, owner, median user (rank 20 of 40) and
four users. The four comic-book reads answer `source-unavailable` on both sides, as before.

## Conditions

- **Host and dataset:** `file2.sql` (sha256 prefix `2ff92d43`), migrated by the legacy migration.
  - App: 2 CPU / 2 GiB, planned `slots=1 backgroundLimit=1` on both sides.
  - Database: 1.5 GiB until listening, then lowered live to 768 MiB.
  - The probes, guard, egress block, claim triggers and driver steps are those of phases 3 and 4. The driver ran
    both sides in one invocation and dropped the database volume between them.
- **Images:** built locally for linux/amd64 from `git archive` of each commit, one build at a time, with the
  builder cache pruned after each step. They were shipped with `docker save | ssh docker load`. Both sides' images
  were loaded before the run started, so no image load overlapped a window.
- **Other tenants' CPU (base / head):**

  | Window      | Base | Head |
  | ----------- | ---: | ---: |
  | Migration   | 0.37 | 0.37 |
  | Drain       | 0.33 | 0.37 |
  | Steady      | 0.35 | 0.39 |
  | Library     | 0.38 | 0.36 |
  | Owner       | 0.39 | 0.35 |
  | Median user | 0.39 | 0.37 |
  | Four users  | 0.38 | 0.37 |

  Values are cores.

- **Demo stopped:** the demo app and its database were down from 15:24 to 21:32 UTC, stopped before the base
  restore. They were started again afterwards (database first), and both report healthy.

## Failures

- **No new failures.** Both sides had no failed interactive folds, refusals, statement timeouts or failed job
  warnings. At stop each side had the 2 known blocked-egress `provider-asset-sync` failures, as on phases 2–4,
  and 12 `ImportsService.startImportRun` error spans in the drain.
- **Laptop Colima stopped** at about 14:28 UTC (19:58 IST), before any build. The Lima log ends without a
  shutdown message. It was started again with `colima start` only, which uses the saved 8 GiB config.
- **First head image build failed:** the linker segfaulted (SIGSEGV) under amd64 emulation while compiling the
  `deno_error_macro` crate. The base build had just compiled the same crate. The retry succeeded.
- **Host disk margin:** with four images loaded, free disk fell to 6,489–6,573 MB on the base side, near the
  guard's 6 GB stop line. During the head restore, which is not a gate window, the base traces were gzipped and
  the base images removed. The head side then ran at 7,002–7,064 MB. The guard never stopped anything.
