# Baseline

Recorded on 2 Dec for phase 0. Each phase is checked against these numbers, using the setup in
[Where to measure](00-design-and-baseline.md#where-to-measure). Aggregates only.

## Size

At `03dfcd87df` (the plan's commit; production code is unchanged since `ecff3844a2`). Method:
`git ls-files`, newline count per file, paths classified as below. Tests are `.test.`, `.spec.`,
`test-support` and `testing` paths; `e2e/` is counted on its own.

| Category                    |     Lines |
| --------------------------- | --------: |
| Production TypeScript       |   402,511 |
| Unit and integration tests  |   376,878 |
| E2E tests                   |    87,109 |
| Drizzle snapshots           |    32,699 |
| Translations (non-English)  |    29,622 |
| Markdown                    |    27,156 |
| Lockfiles                   |     6,660 |
| Other                       |    53,597 |
| **Total**                   | 1,016,232 |

"Other" includes 11,025 lines of Rust (the sandbox daemon), about 16k newline bytes inside images,
JSON, CSS, SQL and configuration.

Production TypeScript by area:

| Area                                 |   Lines |
| ------------------------------------ | ------: |
| `kernel/backend`                     | 119,758 |
| `plugins/media`                      |  79,711 |
| `kernel/client`                      |  48,821 |
| `plugins/fitness`                    |  38,266 |
| `packages/contract`                  |  18,277 |
| `packages/plugin-client-sdk`         |  12,929 |
| V10 migration (`apps/server/src/migrations`) | 12,240 |
| `packages/plugin-ui-sdk`             |  11,353 |
| `kernel/sandbox`                     |  10,053 |
| `packages/ryotql-recipes`            |   8,723 |
| `apps/website`                       |   4,961 |
| `packages/plugin-backend-sdk`        |   4,872 |
| `packages/ryotql`                    |   4,292 |
| `packages/plugin-backend-compiler`   |   3,784 |
| `packages/kernel-renderers`          |   3,672 |
| `plugins/fixture`                    |   2,833 |
| Other packages and apps              |  17,966 |

## Real data, measurement host (#1887 campaign)

`2d9c99a141` on `file2.sql` (sha256 prefix `2ff92d43`): 319 users, 175 with events, largest library
14,723 members, 874,055 events, 752,018 entities, 1,012,798 relationships after migration. App 2 CPU /
2 GiB, database 768 MiB, default sandbox settings (`shared` mode, 1,024 MiB budget). Probe samples
come from the re-run with other tenants at 0.29–0.36 cores and the demo app stopped; the steady
window ran once, on a busy host. The full report is in the #1887 PR body and T3 thread
`9c061dfc-76fa-441c-b990-a98d423f8fbb`.

### Migration and fold drain

| Metric                                         | Value                          |
| ---------------------------------------------- | ------------------------------ |
| Migration until listening                      | 3,743 s (before #1889)         |
| Fold drain (listening → quiet)                 | 4,524 s (75.4 min)             |
| Fold jobs / fold-rebuild jobs                  | 2,980 / 118                    |
| App CPU-seconds per fold job                   | 1.45                           |
| Sandbox attempts in drain                      | 2,798                          |
| Host calls per attempt                         | 5.6                            |
| Attempt time p50 / p95                         | 1,037 / 4,479 ms               |
| `reserveRun` wait in drain p50 / p95 / max     | 3.7 s / 16.6 s / 72.6 s        |
| Failed fold jobs, refusals, statement timeouts | 0 / 0 / 0                      |

### Reads (library-check, p50 / p95 ms, SQL ms per request)

| Read                                   | p50   | p95   | SQL |
| -------------------------------------- | ----: | ----: | --: |
| Plugin catalog                         |    97 |   122 |  40 |
| Upcoming                               |   573 |   874 |  50 |
| Continue / backlog, flat               | 152 / 143 | 165 / 183 | 8 / 4 |
| Continue / backlog, shows              | 180 / 149 | 279 / 249 | 14 / 5 |
| Activity                               |   831 | 2,122 |  32 |
| Show detail summary / activity         | 843 / 1,355 | 1,057 / 1,991 | 82 / 411 |
| Analytics summary all / year           | 944 / 726 | 1,031 / 955 | 407 / 184 |
| Analytics trend / hours / ranking / records | 326 / 264 / 222 / 390 | 537 / 829 / 264 / 589 | 66 / 138 / 50 / 174 |
| Fitness totals / rank targets / rank exercises | 859 / 725 / 534 | 1,054 / 913 / 652 | 255 / 438 / 213 |
| View all shows / movies / people, first page | 520 / 696 / 416 | | 258 / 547 / 235 |
| View all, small or empty types         | 69–128 | | 17–26 |
| View all, manga / anime                | 170–203 | | 114–123 |
| Page load (11 home reads in parallel)  | 2,109 | | |

### Writes (warm-writes, p50 / p95 ms)

| Scenario                         | Owner (rank 0)  | Median user (rank 20) |
| -------------------------------- | --------------- | --------------------- |
| Review delete, movie             | 580 / 761       | 577 / 704             |
| Review delete, show              | 1,109 / 1,332   | 964 / 1,401           |
| Progress log, movie              | 1,223 / 1,644   | 926 / 1,048           |
| Progress log, long show          | 1,791 / 3,077   | 1,791 / 2,195         |
| Progress log, short show         | 1,603 / 2,118   | 1,567 / 1,991         |

| Write window   | Attempts | Attempt p50 / p95 | Host calls per attempt | `reserveRun` p50 / p95 / max |
| -------------- | -------: | ----------------- | ---------------------: | ---------------------------- |
| Owner          |      759 | 162 / 1,661 ms    | 2.7                    | 0.1 / 0.5 / 2,714 ms         |
| Median user    |      752 | 160 / 1,046 ms    | 2.1                    | 0.1 / 0.3 / 1,347 ms         |
| Four users     |    3,660 | 187 / 1,287 ms    | 2.4                    | 867 ms / 3.4 s / 10.5 s      |

Four users at once, p50 / p95 ms: progress logs 3,031–8,213 / 7,629–13,993; review deletes
2,109–3,985 / 2,681–7,532; workout saves 5,536–8,947 / 11,057–17,895. 0 refusals, 0 failed folds.

### Background and memory

| Metric                                         | Value                          |
| ---------------------------------------------- | ------------------------------ |
| Database time per 5-minute cron                | 228 ms, 85 statements          |
| Sandbox RSS max (drain / four users)           | 128 / 131 MiB                  |
| App container peak                             | 893 MiB of 2 GiB               |
| Bun process RSS max during drain               | 658 MiB                        |

Known on this commit: one failed `ScriptExecutionWorkflow` after the drain (cause unknown), and
in-place upgrades did not replay folds (fixed after the campaign by `7eee46be53`).

## V10 migration (#1889)

Migration-only runs, including about 12 s of boot, off the measurement host: `file.sql` 26 s,
`file3.sql` 1 m 10 s, `file2.sql` 2 m 56 s.

## Synthetic, local e2e harness (phase 0)

Measured at `03dfcd87df` on the laptop (macOS, unconfined development sandbox), with the shared e2e
backend and no other heavy job running. These compare base against head on the same machine; they
are not host numbers.

### Imports (`e2e/src/api/perf/imports.test.ts`, 3 samples, fresh user each)

Time from creating the run to the run completing, all records created:

| Source family                         | Records | p50       | Max       | Records/s |
| ------------------------------------- | ------: | --------: | --------: | --------: |
| Plugin source: Fitness OpenScale CSV  |   3,201 | 181,963 ms | 190,139 ms |      17.6 |
| `data-json`: 1 entity, 3,201 events   |   3,202 |   7,349 ms |   7,379 ms |     435.7 |
| `data-json`: 1,067 entities, each with a relationship and an event | 3,202 | 47,749 ms | 48,372 ms | 67.1 |

The plugin source is 25× slower per record than `data-json` events. Phase 4 moves `data-json` onto
the plugin-source pipeline, so it must close that gap rather than inherit it.

### Backup export and restore (`kernel/backend/src/modules/backups/streaming-memory.workload.ts`)

One fresh process per size, with relationships equal to entities, twice as many events, and as many
reminders. Times are between the workload's phase logs; peak RSS is the process lifetime peak.

| Phase                              | 5,000 entities | 10,000 entities |
| ---------------------------------- | -------------: | --------------: |
| Seed (SQL fixture)                 |          1.5 s |           2.5 s |
| Export snapshot                    |          6.8 s |          17.2 s |
| Write archive                      |          1.0 s |           1.7 s |
| Validate archive                   |          0.9 s |           1.7 s |
| Stage restore                      |          3.7 s |           7.1 s |
| Restore                            |         12.3 s |          23.1 s |
| Whole process                      |         27.5 s |          94.8 s |
| Peak RSS                           |        360 MiB |         383 MiB |

At 20,000 entities the fixture's `entities.ndjson` passes the archive's 256 MiB entry limit, so the
workload can't run there; 10,000 is the largest size it measures. The whole-process time at 10,000
includes 40 s of post-restore checks and cleanup. To reproduce, run the workload through
`captureTestProcess` from `@ryot-app/testing/process` with `testFileDatabaseEnvironment`, as
`streaming-memory.test.ts` does, and keep its output.
