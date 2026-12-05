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

## Head rerun after the bundle fix

Measured on 3–4 Dec on the measurement host, one head side and, because conditions differed, one base side
again in the same session:

- **Head:** `8d91c621f2`, the `one-way` head with the bundle fix `7b41758db4` and the pin-clearing note
  `8ba79ae25e`, 23:01–02:27 UTC.
- **Base rerun:** `8f95f1b979` again, 02:52–05:47 UTC, so the comparison does not lean on the 3 Dec base
  alone. Other tenants were busier during the head's migration and drain than on the 3 Dec base side.

Same procedure as above: `file2.sql`, migration, drain, steady window, then sanity, library-check, owner,
median-user and four-user probes, demo stopped. Gates compare the head with the base rerun unless noted.

### Verdict

**Blocked.** Warm writes pass overall and are faster than the base rerun for the owner and four users,
but the median user's `review-delete:show-long` is +37% and the drain is +15%. Migration is confounded by
other tenants.

| Gate metric                              | Base rerun |    Head |         Change | Verdict                                |
| ---------------------------------------- | ---------: | ------: | -------------: | -------------------------------------- |
| Warm-write p50, owner (geomean, 5)       |          – |       – |          −3.6% | Pass; no scenario over +5%             |
| Warm-write p50, median user (geomean, 5) |          – |       – |          +6.9% | Explained (below)                      |
| Median user, per scenario                |          – |       – |  1 of 5 > +10% | **Blocked:** `review-delete:show-long` |
| Warm-write p50, four users (geomean, 23) |          – |       – |          −4.8% | Pass                                   |
| Four users, per scenario                 |          – |       – | 4 of 23 > +10% | Within base-to-base noise (below)      |
| Fold drain (last successful fold)        |    4,206 s | 4,844 s |         +15.2% | **Blocked**, partly confounded         |
| Migration until listening                |    1,365 s | 2,094 s |         +53.4% | Confounded by other tenants (below)    |
| New failures, timeouts, refusals         |       none |  1 (\*) |              – | Not caused by the code (below)         |

(\*) One `ScriptExecutionWorkflow` failure in the head's drain; see Failures.

Against the 3 Dec base (`8f95f1b979`, 15:24–18:22 UTC), the head is −9.4% (owner), +3.5% (median user) and
−6.3% (four users) on warm-write p50. The previous head `c6db2865fb` was +5.6%, +3.4% and +13.3%.

### Bundle fix: guest time per sandbox attempt is back to base

| Guest-only time per attempt, p50 | 3 Dec base | Base rerun | `c6db2865fb` |   Head |
| -------------------------------- | ---------: | ---------: | -----------: | -----: |
| Owner window                     |     128 ms |     126 ms |       159 ms | 122 ms |
| Median-user window               |     124 ms |     123 ms |       155 ms | 128 ms |
| Four-user window                 |     149 ms |     140 ms |       179 ms | 141 ms |
| Drain, fold attempts             |     312 ms |     312 ms |       349 ms | 338 ms |
| Drain, asset-sync attempts       |     119 ms |     120 ms |       158 ms | 185 ms |

Compiled scripts as loaded, from the archives in the app images (code plus inline source map):

| Module                                  | Base               | `c6db2865fb`        | Head                |
| --------------------------------------- | ------------------ | ------------------- | ------------------- |
| media `media-fold.sandbox.ts`           | 328.6 KB           | 435.7 KB            | 321.5 KB            |
| fitness `exercise-records`              | 179.6 KB           | 286.7 KB            | 172.5 KB            |
| TMDB movie, module an assets call loads | 45.1 KB (`assets`) | 173.1 KB (provider) | 146.3 KB (provider) |
| TMDB show, module an assets call loads  | 49.0 KB (`assets`) | 201.7 KB (provider) | 174.8 KB (provider) |
| media archive (`zip`)                   | 7,996,105          | 7,174,477           | 5,710,328           |

- **Warm-write windows:** guest time per attempt matches the base rerun within ±5 ms; the 30 ms of
  `c6db2865fb` is gone.
- **Asset syncs are still slower:** since phase 5b a provider is one module, so an asset sync evaluates
  the whole TMDB provider (146–175 KB) where it loaded a 45–49 KB `assets` script at base. The TMDB
  provider also bundles the automation lifecycle contract (about 20 KB of code) through the trending
  output schema in `providers/*/tmdb/shared.ts`. A local sweep (below) confirms this is the remaining
  sandbox-time regression.
- **Folds in the drain (+8%)** ran with other tenants at 0.54 cores against 0.39 and alongside the
  midnight sweep (Failures); in the warm-write windows, where tenants matched, guest time per attempt
  equals the base rerun's.

### Median user `review-delete:show-long`

| Run          | Probe p50 | Sandbox attempts p50 | Fold p50 |
| ------------ | --------: | -------------------: | -------: |
| 3 Dec base   |  1,058 ms |               916 ms |   749 ms |
| Base rerun   |  1,209 ms |             1,040 ms |   986 ms |
| `c6db2865fb` |  1,288 ms |             1,063 ms |   931 ms |
| Head         |  1,659 ms |             1,425 ms | 1,189 ms |

- **Consistently slower on head, in the fold.** Both head runs fold this show 15–25% slower than both base
  runs; SQL per write is unchanged. `progress-log:show-long` folds the same subject at the same speed on
  both sides (1,046–1,192 ms), and the owner's `review-delete:show-long` is +0.8%.
- **Not reproduced locally:** replaying `media-fold` in the sandbox runner with recorded fixtures, one
  and 25 subjects, update and replay, is within ±3.4% of base. It depends on this user's stored fold
  value; a guest profile of this fold on the host data is the next step.

### Four users per scenario

Four scenarios are over +10% and nine are faster by more than 10%. Between the two runs of the base
`8f95f1b979` alone, per-scenario p50 moved from −24% to +51% (`progress-log:show-long` rank 1), with 6 of
23 over +10%. The geomean (−4.8%) is the signal; no scenario's change exceeds the base-to-base spread.

### Fold drain

| Metric                               |     3 Dec base |     Base rerun |           Head |
| ------------------------------------ | -------------: | -------------: | -------------: |
| Last successful fold after listening |        4,276 s |        4,206 s |        4,844 s |
| Whole queue drained after listening  |        4,344 s |        4,219 s |        4,859 s |
| Fold jobs claimed / time per fold    | 2,879 / 1.49 s | 2,893 / 1.44 s | 2,895 / 1.65 s |
| Fold attempts, slot time             |        3,403 s |        3,355 s |        3,686 s |
| Asset-sync attempts, slot time       |          563 s |          587 s |          873 s |
| Other tenants                        |     0.33 cores |     0.39 cores |     0.54 cores |

- **Asset syncs:** +286 s of slot time, the provider-module cost above.
- **Folds:** +331 s of slot time with guest time per fold attempt +8%, under heavier tenant load.
- **The midnight sweep:** the head's drain crossed 00:00 UTC, when the infrequent cron tier runs. The
  `media-monitoring` sweep fired at listening +1,200 s and made 100 entity-population attempts until
  +1,685 s (see Failures); fold throughput dropped to 176 folds in that 10-minute bucket against 360–420
  around it. No base run crossed midnight.

### Migration

| Metric              | 3 Dec base | Base rerun |       Head |
| ------------------- | ---------: | ---------: | ---------: |
| Until listening     |    1,285 s |    1,365 s |    2,094 s |
| Legacy phases sum   |      659 s |      747 s |    1,210 s |
| Other tenants, mean | 0.37 cores | 0.45 cores | 1.17 cores |

One other tenant used about 1.2 of the host's 2 cores through the head's whole migration (22:53–23:33
UTC). No migration code changed between `c6db2865fb` (1,327 s, 0.37 cores) and the head; every legacy
phase is slower by about the same factor (episodic sub-entities 251 → 443 s). This is not a code
regression; it was not re-measured.

### Cron window (15 min steady)

| Metric                                        | Base rerun           | Head                 |
| --------------------------------------------- | -------------------- | -------------------- |
| All statements                                | 252, 1,206 ms        | 252, 1,561 ms        |
| `workflow_execution` root query (3 calls)     | 221.1 ms (max 96.8)  | 0.2 ms               |
| `script_run` pin clearing (3 calls, 300 rows) | 127.6 ms (42.5 each) | 113.0 ms (37.7 each) |
| `sandbox_script` content-hash read (3 calls)  | 32.2 ms              | 19.8 ms              |

The root query stays fixed. Pin clearing cleared 100 rows per call on both sides and costs the same.

### Fairness (four-user probe)

| Metric                                        | Base rerun              | Head                   |
| --------------------------------------------- | ----------------------- | ---------------------- |
| Longest background sandbox admission wait     | 548.4 s (fold)          | 64.6 s (after-hook)    |
| Background admission wait p50 / p95           | 0.06 / 4.8 s            | 0.07 / 47.0 s          |
| `script-run` claim wait p50 / p95 / max       | 950 / 990 / 1,009 s     | 960 / 1,012 / 1,038 s  |
| `script-run` jobs claimed in the probe        | 426                     | 442                    |
| Background fold claim wait p95 / max          | 354 / 548 s             | 149 / 204 s            |
| After-hook runs queued at probe end / at stop | 262 / 226               | 245 / 209              |
| Interactive `reserveRun` p50 / p95 / max      | 636 / 2,671 / 10,306 ms | 627 / 2,830 / 9,409 ms |

The fairness floor bounds background waits at about 65 s on head; after-hook claim waits are the same on
both sides, and head ends with a smaller backlog. Interactive admission p95 is +6%.

### Memory

| Metric                                 |    Base rerun |          Head |
| -------------------------------------- | ------------: | ------------: |
| App container peak (cgroup, at stop)   |       869 MiB |       804 MiB |
| App peak since start, during the drain |       987 MiB |       970 MiB |
| Sandbox RSS max, drain / four users    | 148 / 123 MiB | 153 / 126 MiB |
| Database peak during migration         |     1,536 MiB |     1,536 MiB |

### Other measurements

Library-check (118 reads): head p50 −4.4%, p95 −0.8% against the base rerun. Page load, 11 reads in
parallel (one sample): 2,902 ms base rerun, 3,077 ms head. Sanity, library-check, owner, median-user (rank
20 of 40) and four-user probes passed on both sides; the four comic-book reads answer
`source-unavailable` on both, as before.

### Conditions

| Window      | Base rerun | Head |
| ----------- | ---------: | ---: |
| Migration   |       0.45 | 1.17 |
| Drain       |       0.39 | 0.54 |
| Steady      |       0.38 | 0.38 |
| Library     |       0.40 | 0.38 |
| Owner       |       0.37 | 0.38 |
| Median user |       0.39 | 0.49 |
| Four users  |       0.36 | 0.34 |

Other tenants' CPU in cores on the 2-core host. Images were built locally for linux/amd64 from
`git archive` of each commit with the builder cache pruned after each step; the base images were the
3 Dec builds. The demo app and its database were stopped at 23:01 UTC and stay stopped until the final
host run.

### Failures

- **One `ScriptExecutionWorkflow` failed in the head's drain, from the midnight cron.** The infrequent
  cron tier defaults to `0 0 * * *`; at 00:00 UTC the `media-monitoring` sweep refreshed monitored media.
  Each entity population failed on the blocked egress, the population job retried 100 times, and the sweep
  workflow failed. It added 100 `entity-population` claims, 5,050 failed `awaitEntityPopulation` polls and
  10 `ERROR` log lines. The population code is unchanged since `c6db2865fb`; no base run crossed midnight.
- **No other failures.** No failed interactive folds, refusals, statement timeouts or failed job warnings
  on either side; the 2 known blocked-egress `provider-asset-sync` failures at stop, as before.
- **Base rerun, first attempt stopped by the guard:** free disk fell to 6,095 MB during its migration, under
  the guard's 6 GB line, with the head images and uncompressed head traces still on the host. They were
  removed (copies kept on the laptop), and the base side restarted from the restore at 02:52 UTC.
- **Laptop Colima stopped on its own** at about 22:28 UTC (03:58 IST) before the builds; it was started
  again with `colima start` only.

## Head rerun with per-operation provider modules

Measured on 4 Dec, 08:50–12:04 UTC, on the measurement host: head `61a06bfdc9`, which compiles and installs each
provider operation as its own module (with `80715ac833`), against the base rerun (`8f95f1b979`, 02:52–05:47
UTC). Same procedure as above. The first attempt was stopped by the guard during the migration (see
Failures) and restarted from the restore.

### Verdict

**Blocked on the drain; the cause is found and fixed in `49f13e0c00`, not yet re-measured on the host.**
Warm writes pass for the owner and median user, and the median user's `review-delete:show-long`, blocked on
`8d91c621f2`, is +2.5%. The drain is +23%: after the per-operation change every operation script of a
provider kept `assetInputs`, so the asset-sync backfill query visited each entity once per operation.

| Gate metric                              | Base rerun |    Head |         Change | Verdict                                            |
| ---------------------------------------- | ---------: | ------: | -------------: | -------------------------------------------------- |
| Warm-write p50, owner (geomean, 5)       |          – |       – |          −1.8% | Pass; no scenario over +5%                         |
| Warm-write p50, median user (geomean, 5) |          – |       – |          +1.7% | Pass                                               |
| Median user, per scenario                |          – |       – |  1 of 5 > +10% | `progress-log:show-long` +10.6%, within spread     |
| Warm-write p50, four users (geomean, 23) |          – |       – |          +5.1% | Explained: sandbox admission queueing (below)      |
| Four users, per scenario                 |          – |       – | 9 of 23 > +10% | Same (below)                                       |
| Fold drain (last successful fold)        |    4,206 s | 5,172 s |         +23.0% | **Blocked**; backfill query, fixed in `49f13e0c00` |
| Migration until listening                |    1,365 s | 1,495 s |          +9.5% | Explained: other tenants (below)                   |
| New failures, timeouts, refusals         |       none |    none |              – | Pass                                               |

- **Median user `progress-log:show-long`:** 1,656 ms base rerun, 1,782 ms 3 Dec base, 1,693 ms
  `8d91c621f2`, 1,832 ms head. Between the two base runs this probe's scenarios moved from −24.5% to
  +14.9%, and guest time per attempt in the window is equal (below).
- **Four users:** all POSTs together took +2.4% (4,300 → 4,402 s) with identical request and sandbox-call
  counts; sandbox admission waits are 58% of that time on both sides (2,484 → 2,542 s). The worst
  scenario, `progress-log:movie-short` (+30% to +42% at ranks 0, 2 and 3), runs in the same minutes for those
  users, so its ranks are not independent samples; SQL per write is +44 ms of its +1,150 ms.

### Drain: the asset-sync backfill query

| Metric                                 |     Base rerun |   `8d91c621f2` |           Head |
| -------------------------------------- | -------------: | -------------: | -------------: |
| Last successful fold after listening   |        4,206 s |        4,844 s |        5,172 s |
| Whole queue drained after listening    |        4,219 s |        4,859 s |        5,176 s |
| Fold attempts, slot time               | 2,323, 3,355 s | 2,323, 3,686 s | 2,477, 4,194 s |
| Fold guest time per attempt, p50       |         312 ms |         338 ms |         332 ms |
| Asset-sync attempts, slot time         |   3,376, 587 s |   3,167, 873 s |   2,928, 619 s |
| Asset-sync guest time per attempt, p50 |         120 ms |         185 ms |         150 ms |
| Backfill query calls, total time       |      14, 308 s |      16, 241 s |    18, 1,813 s |
| Database CPU                           |     0.27 cores |     0.24 cores |     0.39 cores |
| Other tenants                          |     0.39 cores |     0.54 cores |     0.35 cores |

- **Cause:** the backfill selects entities whose provider's `assets` script declares `assetInputs` for the
  entity's schema. The plan starts from the provider scripts and reaches entities by provider, and since
  `61a06bfdc9` every operation row of a provider carried the provider's `assetInputs` (`show.tmdb` has 7
  rows, 6 with them), so each entity was visited once per such row. The 18 calls averaged 101 s (max 177 s)
  against 22 s, and the extra database work slowed folds' host calls: fold slot time is +839 s while fold
  guest time is +110 s.
- **Fix, measured on the head's drained data:** with every sync row pending again, inside a rolled-back
  transaction, one backfill call took 76.1 s as installed (4.35M entity rows visited). With `assetInputs`
  only on the `assets` operation row it took 8.2 s and 8.1 s (728k rows), the same as one script row per
  provider, the base shape (8.2 s). `49f13e0c00` stores `assetInputs` only on that row; the asset sync reads
  them from it.
- **Asset syncs themselves recovered:** slot time is back near base (619 against 587 s). Guest time per
  attempt is still +30 ms; the `assets` module is 47.7–52.0 KB against 45.1–49.0 KB at base, and each
  operation row runs with the provider's union of runtime imports. Not separated on the host.

### Guest time per sandbox attempt

| Window, p50 | Base rerun | `8d91c621f2` |   Head |
| ----------- | ---------: | -----------: | -----: |
| Owner       |     126 ms |       122 ms | 123 ms |
| Median user |     123 ms |       128 ms | 122 ms |
| Four users  |     140 ms |       141 ms | 139 ms |

Compiled modules in the per-operation build: `media-fold` 321.5 KB, fitness `exercise-records` 172.5 KB,
TMDB `assets` 47.7 KB (movie) and 52.0 KB (show), TMDB show `details` 109.3 KB; media archive 6,867,939
bytes.

### Migration

1,495 s until listening against 1,365 s; legacy phases 855 against 747 s. Every database-bound legacy phase
is slower (episodic sub-entities 295 → 336 s, metadata → entity 49 → 72 s), none of which runs provider
code; other tenants used 0.61 cores against 0.45 and the host's mean 1-minute load was 6.2 against 4.7.

### Cron window (15 min steady)

| Metric                                        | Base rerun           | Head                 |
| --------------------------------------------- | -------------------- | -------------------- |
| All statements                                | 252, 1,206 ms        | 252, 1,449 ms        |
| `workflow_execution` root query (3 calls)     | 221.1 ms             | 0.3 ms               |
| `script_run` pin clearing (3 calls, 300 rows) | 127.6 ms (42.5 each) | 109.2 ms (36.4 each) |
| `sandbox_script` content-hash read (3 calls)  | 32.2 ms              | 27.7 ms              |
| Signal target read (3 calls)                  | 126.0 ms             | 832.4 ms             |

The difference is the signal target read, which this change does not touch.

### Fairness (four-user probe)

| Metric                                        | Base rerun              | Head                    |
| --------------------------------------------- | ----------------------- | ----------------------- |
| Longest background sandbox admission wait     | 548.4 s (fold)          | 64.6 s (fold)           |
| Background admission wait p50 / p95           | 0.06 / 4.8 s            | 0.10 / 49.2 s           |
| `script-run` claim wait p50 / p95 / max       | 950 / 990 / 1,009 s     | 936 / 1,006 / 1,014 s   |
| `script-run` jobs claimed in the probe        | 426                     | 410                     |
| Background fold claim wait p95 / max          | 354 / 548 s             | 216 / 289 s             |
| After-hook runs queued at probe end / at stop | 262 / 226               | 285 / 241               |
| Interactive `reserveRun` p50 / p95 / max      | 636 / 2,671 / 10,306 ms | 586 / 2,702 / 14,589 ms |

### Memory

| Metric                                 |    Base rerun |          Head |
| -------------------------------------- | ------------: | ------------: |
| App container peak (cgroup, at stop)   |       869 MiB |       859 MiB |
| App peak since start, during the drain |       988 MiB |       997 MiB |
| Sandbox RSS max, drain / four users    | 148 / 123 MiB | 144 / 122 MiB |
| Database peak during migration         |     1,536 MiB |     1,536 MiB |

### Other measurements and conditions

Library-check (118 reads): head p50 −2.9%, p95 +3.9%. Page load, 11 reads in parallel (one sample): 2,902 ms
base rerun, 2,449 ms head. Sanity, library-check, owner, median-user (rank 20 of 40) and four-user probes
passed; the four comic-book reads answer `source-unavailable` on both sides, as before. Other tenants' CPU,
base rerun / head, in cores: migration 0.45 / 0.61, drain 0.39 / 0.35, steady 0.38 / 0.38, library 0.40 /
0.39, owner 0.37 / 0.40, median user 0.39 / 0.40, four users 0.36 / 0.34. The demo app and its database were
started again at 12:11 UTC, both healthy.

### Failures

- **No new failures.** No failed interactive folds, refusals, statement timeouts or failed job warnings;
  the 2 known blocked-egress `provider-asset-sync` failures at stop, as before. The run did not cross
  midnight.
- **First attempt stopped by the guard:** free disk reached 6,119 MB during the migration, under the
  guard's 6 GB line, starting 540 MB lower than the base rerun because of other tenants' growth. The guard's
  line was lowered to 5 GB and the side restarted from the restore at 08:50 UTC; the lowest free disk was
  5,938 MB.

## Confirming head run after the provider-call and cron fixes

Measured on 4 Dec, 13:33–16:46 UTC: head `b8fdc57115`, with the fixes below and the Metron comic-book
commits merged from `one-way` (`2b2550763d`), against the base rerun (`8f95f1b979`). Same procedure as
above.

### Fixes in this round

- **Per-operation runtime imports: not changed.** No operation module of the 150 in the media and fitness
  archives imports less than its provider's union, so per-operation imports would change no stored row and no
  snapshot tier. The base `assets` scripts already ran on the `data` tier through
  `@ryot-app/plugin-kit/languages`. The local A/B against `8f95f1b979` (60 samples) puts TMDB movie and show
  `assets`, AniList and Open Library within 5%, cold and warm (Sandbox-time sweep, phase-5-local.md).
- **Side-effect imports.** No plugin module has a top-level expression statement, uses `globalThis`, or
  imports a module without bindings, so nothing relies on a side effect of an import an operation drops. An
  import with no value bindings stays in every operation's module; a compiler test covers it.
- **Slug collisions.** `ryot plugin build` and ingestion reject a script whose slug equals a provider operation's
  stored slug through one check in the contract; script references resolve declared scripts only.
- **Cron signal-target read.** Every target checked global data changes with a sequential scan of
  `data_change`: an `or` over the schedule's read schemas kept the planner off the
  `(user_id, schema_slug, transaction_id)` index. The cost grew with targets × table size; head's evaluations
  kept snapshots taken during the drain, so pruning kept more rows. Each key is now checked with index
  probes, its latest change at or after the snapshot's `xmax` and its changes by transactions in progress at
  the snapshot, which is equivalent to the visibility test. Local DB, 41 targets, 52,600 changes:

  | Shape                                       | Before                  | After                |
  | ------------------------------------------- | ----------------------- | -------------------- |
  | Snapshot held back by a running transaction | 58.7 ms, 16,548 buffers | 0.62 ms, 620 buffers |
  | Fresh snapshot                              | 59.3 ms, 13,656 buffers | 0.70 ms, 620 buffers |

### Verdict

**Blocked on the drain (+11.7%); its remaining cause is found and fixed in `e059bf09e1`, which was not
on the host.** Warm writes are slower in every window, but this run's own CPU work matched the base rerun and
the windows ran under heavier host load (below); they are confounded, not regressed by code.

| Gate metric                              | Base rerun |    Head |          Change | Verdict                                  |
| ---------------------------------------- | ---------: | ------: | --------------: | ---------------------------------------- |
| Warm-write p50, owner (geomean, 5)       |          – |       – |           +8.4% | Confounded by host load (below)          |
| Warm-write p50, median user (geomean, 5) |          – |       – |           +8.9% | Confounded by host load (below)          |
| Warm-write p50, four users (geomean, 23) |          – |       – |          +20.2% | Confounded by host load (below)          |
| Fold drain (last successful fold)        |    4,206 s | 4,700 s |          +11.7% | **Blocked**; backfill plan, `e059bf09e1` |
| Migration until listening                |    1,365 s | 1,289 s |           −5.6% | Pass                                     |
| New failures, timeouts, refusals         |          2 |     102 | asset-sync jobs | Open (Failures)                          |

### Warm writes: same work, heavier host

| Window      | App CPU-s (base rerun / `61a06bfdc9` / head) | Host load, mean    | Other tenants, cores | Guest time per attempt, p50 |
| ----------- | -------------------------------------------- | ------------------ | -------------------- | --------------------------- |
| Owner       | 453 / 466 / 470                              | 3.10 / 3.19 / 4.61 | 0.37 / 0.40 / 0.45   | 126 / 123 / 132 ms          |
| Median user | 366 / 372 / 380                              | 2.78 / 3.23 / 3.35 | 0.39 / 0.40 / 0.42   | 123 / 122 / 129 ms          |
| Four users  | 1,714 / 1,735 / 1,839                        | 3.83 / 3.92 / 4.52 | 0.36 / 0.34 / 0.49   | 140 / 139 / 159 ms          |

The fold, review and workout modules are byte-identical to `61a06bfdc9`'s, whose warm writes passed
(−1.8%, +1.7%, +5.1%), and no change since then is on the write path. Guest time per attempt on identical
code rose 4–15%, and the same CPU work took longer wall-clock. Library-check reads, measured under normal
conditions (0.39 cores of tenants, load 2.5), are −3.8% at p50.

### Drain: the asset-sync backfill plan

| Metric                                 |     Base rerun |   `61a06bfdc9` |           Head |
| -------------------------------------- | -------------: | -------------: | -------------: |
| Last successful fold after listening   |        4,206 s |        5,172 s |        4,700 s |
| Fold attempts, slot time               | 2,323, 3,355 s | 2,477, 4,194 s | 2,377, 3,729 s |
| Fold guest time per attempt, p50       |         312 ms |         332 ms |         313 ms |
| Asset-sync attempts, slot time         |   3,376, 587 s |   2,928, 619 s |   3,574, 681 s |
| Asset-sync guest time per attempt, p50 |         120 ms |         150 ms |         128 ms |
| Backfill query calls, total time       |      14, 308 s |    18, 1,813 s |      16, 862 s |
| Database CPU                           |     0.27 cores |     0.39 cores |     0.31 cores |
| Other tenants                          |     0.39 cores |     0.35 cores |     0.36 cores |

Fold guest time equals base; the extra fold slot time is in host calls beside the backfill's 54 s calls. With
statistics that see many pending rows, the backfill still starts from all 153 provider operation scripts
through `sandbox_script.provider_id` and visits each entity once per script of its provider, because its
`assetInputs` filter references the entity. On the head's drained data, in rolled-back transactions:

| Backfill call, all 280,892 sync rows pending | `b8fdc57115` | `e059bf09e1` |
| -------------------------------------------- | -----------: | -----------: |
| Statistics as left by the run                |      17.7 ms |       7.2 ms |
| Analyzed, as during the drain                |       40.4 s |      12.7 ms |
| Analyzed, half the rows already requested    |       37.8 s |        4.0 s |

`e059bf09e1` reads the declared provider and schema pairs once and matches entities against them, so no join
order multiplies. One script row per provider, the base shape, took 8.8 s in the analyzed case.

### Cron window (15 min steady)

| Metric                                | Base rerun         | Head               |
| ------------------------------------- | ------------------ | ------------------ |
| All statements                        | 252, 1,206 ms      | 252, 3,184 ms      |
| Signal target read (3 calls)          | 126.0 ms           | 175.0 ms           |
| Evaluation snapshot advance (3 calls) | 132.2 ms (72 rows) | 88.3 ms (112 rows) |
| `sandbox_script` content-hash read    | 32.2 ms            | 2,405.1 ms         |
| `script_run` pin clearing (3 calls)   | 127.6 ms           | 101.0 ms           |

The content-hash read is unchanged code; it took 800 ms per call only in this window after the drain,
11.8 ms in the four-user window and 6.6 ms on the stopped database. The target read in the busy windows
(owner 482 against 379 ms, median user 1,152 against 690 ms) returns the same targets per cron tick as base;
on the stopped database it takes 16.5 ms with index probes only.

### Fairness, memory and other measurements

| Metric                                     | Base rerun              | Head                    |
| ------------------------------------------ | ----------------------- | ----------------------- |
| Longest background sandbox admission wait  | 548.4 s (fold)          | 63.1 s (fold)           |
| Background fold claim wait p95 / max       | 354 / 548 s             | 170 / 228 s             |
| `script-run` claim wait p50 / p95 / max    | 950 / 990 / 1,009 s     | 1,025 / 1,166 / 1,209 s |
| After-hook runs queued at probe end / stop | 262 / 226               | 287 / 255               |
| Interactive `reserveRun` p50 / p95 / max   | 636 / 2,671 / 10,306 ms | 708 / 3,294 / 12,355 ms |
| App container peak (cgroup, at stop)       | 869 MiB                 | 810 MiB                 |
| Sandbox RSS max, drain / four users        | 148 / 123 MiB           | 152 / 120 MiB           |

Library-check (118 reads) p50 −3.8%, p95 −0.4%; page load 2,902 against 3,079 ms. Sanity, library-check,
owner, median-user and four-user probes passed. Other tenants, base rerun / head, in cores: migration
0.45 / 0.37, drain 0.39 / 0.36, steady 0.38 / 0.41, owner 0.37 / 0.45, median user 0.39 / 0.42, four users
0.36 / 0.49.

### Failures

- **102 `provider-asset-sync` jobs failed for good, against 2.** All are TMDB asset syncs (the only providers
  with an `assets` operation) failing with `SandboxRunError` on the blocked egress. Every asset-sync attempt
  fails in every run (3,574 attempts and 3,574 warnings here, 3,376 and 3,376 at base); base ended with 2 jobs
  past their last attempt, this run with 102. The TMDB `assets` code is byte-identical to `61a06bfdc9`'s,
  which ended with 2. The app logs that would name the final attempts' errors were removed at stop; this is not
  yet explained.
- **Guard:** the run needed the 5 GB disk line: free disk reached 5,712 MB. The guard stays at 5 GB.

## Paired run with the archive hash fix

Measured on 4–5 Dec: base `8f95f1b979` (19:32–22:41 UTC), then head `b6c9fce21c` (02:03–04:48 UTC). Head
adds the `e059bf09e1` backfill fix and a package content hash that covers each stored script's metadata.
Both sides restored `file2` and ran the full campaign; the head side ran a second time because the disk
guard stopped its first attempt (below).

### Verdict

**Pass.** Every gate metric is faster than base, no new failure, timeout or refusal appeared, and the four
four-user scenarios over +10% are within the base-to-base spread.

| Gate metric                              |    Base |    Head |             Change | Verdict                      |
| ---------------------------------------- | ------: | ------: | -----------------: | ---------------------------- |
| Warm-write p50, owner (geomean, 5)       |       – |       – |              −7.3% | Pass; no scenario > +5%      |
| Warm-write p50, median user (geomean, 5) |       – |       – |              −6.3% | Pass; no scenario > +5%      |
| Warm-write p50, four users (geomean, 23) |       – |       – |              −5.2% | Pass; 4 of 23 > +10% (below) |
| Fold drain (last successful fold)        | 4,958 s | 3,958 s |             −20.2% | Pass                         |
| Migration until listening                | 1,370 s | 1,245 s |              −9.1% | Pass                         |
| Failed jobs at stop                      |       2 |       2 | same cause (below) | Pass                         |

Library-check (118 reads) p50 +1.0%, p95 +0.9%; page load 2,654 against 2,361 ms. Sanity, library-check, owner, median-user and four-user probes
passed on both sides.

### Four users per scenario

| Scenario                     | Rank | Base p50 | Head p50 | Change |
| ---------------------------- | ---: | -------: | -------: | -----: |
| `progress-log:movie-short`   |    2 |    2,651 |    3,185 | +20.1% |
| `progress-log:music-long`    |    3 |    5,206 |    6,061 | +16.4% |
| `workout-save:repeat-latest` |    1 |    6,975 |    7,836 | +12.3% |
| `progress-log:movie-short`   |    3 |    2,625 |    2,947 | +12.3% |
| `progress-log:show-short`    |    2 |    6,205 |    6,754 |  +8.8% |

The other 18 range from −32.3% to +4.1%, and 9 are faster by more than 10%. Between this base and the base
rerun of the same commit, per-scenario p50 moved from −47.4% to +36.2%, with 5 of 23 over +10%; on these
scenarios it moved +17.4% (`progress-log:movie-short` rank 1), −18.0% (`workout-save:repeat-latest`) and
−19.6% (`progress-log:music-long`). Fold guest time per attempt is lower on head in this window (p50 140
against 151 ms). Single-user scenarios are all at most +4.9% (`progress-log:show-short`, owner).

### Drain, guest time and backfill

| Metric                                                        |               Base |               Head |
| ------------------------------------------------------------- | -----------------: | -----------------: |
| Last successful fold after listening                          |            4,958 s |            3,958 s |
| Fold guest time per attempt, p50, drain                       |             317 ms |             303 ms |
| Asset-sync guest time per attempt, p50                        |             133 ms |             122 ms |
| Fold guest time per attempt, p50, owner / median / four users | 139 / 136 / 151 ms | 134 / 129 / 140 ms |
| Backfill query calls, total time                              |        17, 948.8 s |         13, 0.82 s |
| App CPU, drain mean                                           |         0.94 cores |         1.08 cores |
| Other tenants, drain                                          |         0.39 cores |         0.29 cores |

The `e059bf09e1` backfill plan holds on the host: 63 ms per call against 55.8 s on base, whose single
script row per provider takes the slow plan under drain statistics too.

### Cron window (15 min steady)

| Metric                                | Base          | Head          |
| ------------------------------------- | ------------- | ------------- |
| All statements                        | 246, 1,228 ms | 246, 1,435 ms |
| Signal target read (3 calls)          | 174.9 ms      | 141.8 ms      |
| Evaluation snapshot advance (3 calls) | 145.0 ms      | 85.9 ms       |
| `sandbox_script` content-hash read    | 34.9 ms       | 609.3 ms      |

The content-hash read is the whole difference, and one call of three took 590 ms. The other two took
19 ms together, and the read takes 12 ms on head's stopped database: a sequential scan of `script_run`
for the script-run retention check and one probe per script, over 263 scripts. It recurs after the head
drains, at 2,405 ms on the `b8fdc57115` run, but this run doesn't show its cause, so it stays open.

### Fairness and memory

| Metric                                     | Base                   | Head                    |
| ------------------------------------------ | ---------------------- | ----------------------- |
| Longest background sandbox admission wait  | 635.0 s (four users)   | 62.4 s (four users)     |
| Background fold claim wait p95 / max       | 621 / 628 s            | 219 / 224 s             |
| `script-run` claim wait p50 / p95 / max    | 949 / 1,000 / 1,020 s  | 886 / 922 / 943 s       |
| After-hook runs queued at probe end / stop | 309 / 270              | 285 / 244               |
| Interactive `reserveRun` p50 / p95 / max   | 594 / 2,557 / 9,604 ms | 568 / 2,601 / 14,204 ms |
| App container peak (cgroup, at stop)       | 878 MiB                | 842 MiB                 |
| Sandbox RSS max, drain / four users        | 153 / 118 MiB          | 168 / 127 MiB           |

Other tenants, base / head, in cores: migration 0.39 / 0.29, drain 0.39 / 0.29, steady 0.41 / 0.31,
owner 0.42 / 0.26, median user 0.41 / 0.34, four users 0.35 / 0.23.

### Failures

- **Both sides ended with 2 failed `provider-asset-sync` jobs, and no other job failed.** Every asset-sync
  attempt fails because the measurement copy has no `tmdbAccessToken` (`SandboxRunError: Plugin config key
"tmdbAccessToken" is not configured`), so the campaign parks the backfill at listening + about 3,530 s by
  deleting queued and failed asset-sync jobs. The 2 failed jobs are the ones running at park time, which
  exhaust their 3 attempts afterwards. Every `job failed` line in both sides' app logs has this cause.
- **The 102 failures of the `b8fdc57115` run.** There, 98 jobs were queued 33 s after the park beside the 2
  running: a backfill transaction (100 entities, about 54 s per call on that code) had read its targets
  before the park and inserted their jobs after it, and all 100 then failed their 3 attempts. With
  `e059bf09e1` no call spans the park.

### Disk and the first head attempt

The host has 38 GB of disk, shared with other tenants whose volumes grew about 0.8 GB during the base side.
The guard stops the measurement under 5 GB free.

| Attempt                                        | Free disk before restore | Lowest free disk            | Outcome  |
| ---------------------------------------------- | -----------------------: | --------------------------- | -------- |
| Base, both sides' images loaded                |                10,117 MB | 5,065 MB, migration         | Stopped  |
| Base, head images removed                      |                10,754 MB | 5,624 MB                    | Complete |
| Head, base images removed                      |                10,396 MB | 5,119 MB, drain at +4,743 s | Stopped  |
| Head, after `apt-get clean` and journal vacuum |                10,628 MB | 5,162 MB, four users        | Complete |

The guard line stays at 5 GB. The first head attempt's migration took 1,802 s: its index restore ran while
other tenants used 1.18 of the host's 2 cores (0.39 at base). The rerun took 1,245 s with the same code.
