# Phase 1 Measurements: Sandbox Resources

Measured on 2 Dec at the phase 1 head `d02ab9b43a` against the #1887 campaign numbers in
[baseline.md](../baseline.md). Several gate metrics came out more than 10% worse than the campaign, so
the phase's base `d6f307026e` ran once under the same conditions to attribute them. Aggregates only.

## Verdict

Phase 1 passes its gate. Two items need attention: background `reserveRun` tails at 1 slot, and a 7.9%
owner warm-write p50 increase that is explained below rather than blocked.

| Gate metric                              | Campaign            | Base `d6f307026e`   | Head `d02ab9b43a`   | Head vs campaign | Head vs base | Verdict |
| ---------------------------------------- | ------------------- | ------------------- | ------------------- | ---------------: | -----------: | ------- |
| Fold drain, 1 slot (enabled users' work) | 4,524 s             | 5,203 s             | 5,214 s             | +15.3%           | +0.2%        | Pass: the increase is post-campaign |
| Warm-write p50, owner (geomean, 5)       | –                   | +5.2% vs campaign   | –                   | +13.5%           | +7.9%        | Explained (phase 1 share 5–10%) |
| Warm-write p50, median user (geomean, 5) | –                   | +14.7% vs campaign  | –                   | +15.9%           | +1.1%        | Pass: post-campaign |
| Warm-write p50, four users (geomean, 23) | –                   | +8.7% vs campaign   | –                   | −3.9%            | −11.6%       | Pass |
| `reserveRun` p50 / p95 / max, owner      | 0.1 / 0.5 / 2,714 ms | 0.1 / 155 / 3,484 ms | 0.1 / 1.8 / 4,502 ms | max +66%        | max +29%     | Pass for interactive; background tail |
| `reserveRun` p50 / p95 / max, median     | 0.1 / 0.3 / 1,347 ms | 0.1 / 1.2 / 1,193 ms | 0.1 / 0.8 / 2,383 ms | max +77%        | max +100%    | Pass for interactive; background tail |
| `reserveRun` p50 / p95 / max, four users | 867 / 3,382 / 10,464 ms | 956 / 3,381 / 13,870 ms | 573 / 3,227 / 747,736 ms | p50 −34%, max ×71 | p50 −40% | Pass for interactive; background starves |
| `reserveRun` in drain p50 / p95 / max    | 3.7 / 16.6 / 72.6 s | 3.9 / 17.4 / 78.7 s | 0.015 / 1.9 / 30.1 s | −99.6% p50     | −99.6% p50   | Pass |
| 4 GiB / 2 slots                          | Local clone only, direction only (see below) | | | | | Pass (direction) |

- **`reserveRun` split by lane, head vs base.** The campaign recorded only the combined
  distribution.
  - **Interactive, owner:** p50 0.1 / 0.1 ms, p95 0.3 / 0.3 ms, max 1,479 / 1,633 ms.
  - **Interactive, median user:** p95 0.2 / 0.2 ms, max 1,055 / 127 ms.
  - **Interactive, four users:** p50 635 / 906 ms, p95 2,928 / 3,324 ms, max 12.0 / 13.9 s.
  - **Background, four users:** max 747.7 / 13.2 s.

  Every wait over 15 s on head was an automation run or a fold job waiting behind interactive writes.
  The new single priority rule is doing its job, but at 1 slot a background run can wait more than
  12 minutes while four users write. That is a design question for phase 2, not a user-visible wait.
- **Owner writes +7.9% vs base.** Interactive admission waits and host-call time are unchanged
  (host-call p50 51 vs 53 ms). Sandbox attempt p50 is 186 → 200 ms and guest-only time per attempt is
  123 → 133 ms (+7.5%). Per scenario, the movie and show-short progress logs are +24% and the rest
  −14% to +7%. On this host, base itself moved −20% to +29% per scenario against the campaign.
- **Drain.** Enabled users' fold work ends at the same time on base and head (+0.2%), although head
  runs one fold job at a time (base: 4) at one slot. Both sides do more work than the campaign:
  - sandbox attempts: campaign 2,798, base 3,107, head 4,968, with head counting extra fast-failing
    asset-sync attempts;
  - rebuild markers: 547 on base and 543 on head, against 118.

  The +15% against the campaign is therefore post-campaign.

## Other measurements

| Metric                                         | Campaign                | Base                    | Head                    |
| ---------------------------------------------- | ----------------------- | ----------------------- | ----------------------- |
| Migration until listening                      | 3,743 s (before #1889)  | 1,381 s (DB at 1.5 GiB) | 1,262 s (DB at 1.5 GiB) |
| Successful folds in drain / rebuild markers    | 2,980 / 118             | 3,080 / 547             | 3,028 / 543             |
| Sandbox attempts in drain                      | 2,798                   | 3,107                   | 4,968                   |
| Host calls per attempt                         | 5.6                     | 5.1                     | 3.5                     |
| Attempt time p50 / p95                         | 1,037 / 4,479 ms        | 1,027 / 4,171 ms        | 356 / 2,413 ms          |
| Library-check p50 / p95 (geomean, 118 reads)   | –                       | +3.5% / +9.2% vs campaign | +1.8% / +10.2% vs campaign (−1.6% / +0.9% vs base) |
| Page load, 11 reads in parallel (10 samples, two alternating runs) | 2,109 ms (1 sample) | p50 2,435 and 3,339 ms | p50 2,444 and 2,311 ms |
| Database time per 5-minute cron                | 228 ms, 85 statements   | 188 ms, 86 statements   | 287 ms, 86 statements   |
| Sandbox RSS max, drain / four users            | 128 / 131 MiB           | 132 / 91 MiB            | 156 / 125 MiB           |
| App container peak (probe app)                 | 893 MiB of 2 GiB        | 858 MiB                 | 885 MiB                 |
| Failed interactive folds, refusals, statement timeouts | 0 / 0 / 0       | 0 / 0 / 0               | 0 / 0 / 0               |

- **Reads.** The library-check's single page-load sample was 9,251 ms on head. That sample was an
  outlier: rerun 10 times per side, alternating images on one database, head matched base. Plugin
  catalog p50 is 97 / 101 / 182 ms (campaign / base / head). Upcoming is 573 / 1,206 / 719 ms.
- **Cron.** Head spends 69 ms per run on the `workflow_execution` root lookup, against 13 ms on base.
  It is the only statement that differs, and the window is a single 15-minute sample. Phase 1 changes
  how automation run jobs are registered, so this needs a follow-up before phase 2 builds on it.
- **Probes.** Every probe passed on both sides. The derived data after the drain matches the campaign
  (35,046 relationship values, 13,749 with a sort key, 128,001 rollup rows).

## Local clone at 4 GiB (direction only)

Colima, app 2 CPU / 4 GiB, DB 768 MiB, `file.sql` (one user). The host can't hold a 4 GiB app
container: it has 3.8 GB in total and 1.4–2.1 GB available. Base planned `lane` with a 1.5 GiB budget;
head planned 2 slots with a background limit of 1.

| Metric                                         | Base             | Head             |
| ---------------------------------------------- | ---------------- | ---------------- |
| Drain end after listening (15 s samples)       | 136 s            | 122 s            |
| Fold p50 / p95 in drain                        | 356 / 737 ms     | 156 / 376 ms     |
| `reserveRun` in drain p50 / p95 / max          | 216 / 499 / 4,823 ms | 39 / 130 / 1,463 ms |
| Owner warm-write p50 (9 scenarios)             | 118–299 ms       | within −3% to +1% of base |
| `reserveRun` during writes p50 / p95 / max     | 0.0 / 0.1 / 0.3 ms | 0.0 / 0.1 / 120 ms |

## Conditions

- **Host and dataset:** `file2.sql` (sha256 prefix `2ff92d43`), migrated by the legacy migration.
  - App: 2 CPU / 2 GiB, planned 1 slot (head) or `shared`, 1,024 MiB (base).
  - Database: 768 MiB during the drain and probes. Default `SANDBOX_MEMORY_BUDGET_MIB`.
  - Probes, knobs and guard as in the campaign.
- **Demo stopped:** the demo app and its database were stopped for the whole run, 09:31–20:36 UTC.
  They were started again afterwards (database first) and both report healthy. The campaign's drain
  ran with the demo up; its probe rerun ran with it stopped.
- **Other tenants' CPU** was 0.32–0.40 cores on average in every window, on both sides (campaign:
  0.29–0.36). The library-check probe waited for under 0.65 cores over 30 minutes (0.38 on head, 0.39 on base).
- **Database raised for the migration:** at 768 MiB the V10 migration is killed on both `d6f307026e`
  and `d02ab9b43a`. One Postgres backend reaches about 596 MB during #1889's deferred index and
  foreign-key rebuild. This reproduced on the host and on the local clone for both commits. The
  database therefore ran at 1.5 GiB until the app was listening and was then lowered to 768 MiB live,
  without a restart. Migration times are not comparable with the campaign's.
- **Disabled users' folds parked on both sides:** `7eee46be53` replays folds for every user with
  ready installations and no folded values, including disabled accounts. Their folds fail with
  "Fold script is unavailable", and each failing job splits into one job per subject, reaching about
  52k jobs at listen + 87 min. Once no enabled user had fold work left (listen + 5,214 s on head,
  + 5,215 s on base), the queued jobs of disabled users were deleted from the measurement copy, as the
  campaign parked the asset backfill. Without this, head would churn for hours at one fold job at a
  time; base churns 4 at a time.

## Failures

- V10 migration OOM at a 768 MiB database, on base and head (above). It predates phase 1.
- Fold jobs of disabled users fail endlessly through per-subject splitting (above). It predates
  phase 1, and phase 1 slows the churn at 1 slot.
- Provider asset syncs fail with egress blocked, as in the campaign: head 671 and base 102 failed by
  the drain's end.
- The first host attempt's three migration retries queued the per-user rebuilds three times. That
  run was discarded and restored again.
