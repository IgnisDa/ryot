# Phase 0: Design Note And Baseline

No production code changes in this phase.

## Numbers that already exist

Read these before measuring anything. Reuse them where they cover the same probe, dataset and commit
range, and measure only what is missing.

### #1887 (`perf-follow-up`, open)

- **Host campaign, finished 2 Dec.** Both sides were restored from the same dump and migrated by the
  legacy migration on the measurement host: `b1138f43d6` (`ultra-rewrite`) before, `2d9c99a141` after.
  No guard stops. The after side ran on a quieter host (the demo app was stopped; other tenants used
  0.29–0.36 cores), so its read times look somewhat better than they would under equal load.

  | Metric                                    | Before                   | After                  |
  | ----------------------------------------- | -----------------------: | ---------------------: |
  | Migration until the app is serving        | 3,853 s                  | 3,743 s                |
  | Fold drain                                | 233.5 min                | 75.4 min               |
  | Host calls per fold attempt               | 60.7                     | 5.6                    |
  | App CPU-seconds per fold job              | 4.39                     | 1.45                   |
  | Database time per cron run, settled host  | 749 ms                   | 228 ms                 |
  | Continue / backlog (shows), p50           | 838 / 707 ms             | 180 / 149 ms           |
  | Analytics summary / trend / ranking, p50  | 5,964 / 1,840 / 1,345 ms | 944 / 326 / 222 ms     |
  | Plugin catalog payload                    | 567 KB                   | 1.1 KB                 |
  | Page load                                 | 6.4 s                    | 2.1 s                  |
  | Library check probe, total                | 1,003 s                  | 836 s                  |
  | Owner / median-user write probe, total    | 510 / 462 s              | 493 / 410 s            |

  - Writes are unchanged at equal load (within ±7%), with no refusals.
  - Sandbox memory at the default 1,024 MiB budget: sandbox RSS peaked at 131 MiB and the app container
    at 893 MiB, with no OOM. Host available memory bottomed at 472 MiB, 0.9–1.8 GiB into swap.
  - Still above the 250 ms p50 target: upcoming, show detail, the people, show and movie lists,
    analytics summary and hours, the fitness reads, and activity.
  - Paged "View all" reads cost 16–20 ms more for small or empty media types and about 115 ms more
    for manga and anime.
  - Failures on the after side: one `ScriptExecutionWorkflow` (cause unknown) and 420 failed
    asset-sync attempts against 145 before. Asset sync was still catching up on both sides when
    measurement stopped, so the asset-sync count is not a baseline.
  - The campaign does not cover the commits after `2d9c99a141`: #1888, #1889, `7eee46be53` (fold
    revision replay) and `458a93e5f2` (`user-data-limits`: lists page through every row). See
    [Where to measure](#where-to-measure).
- **Local measurements** (seeded laptop databases; direction only, the host runs reads 3–5× and writes
  5–6× slower):

  | Area                        | Before (host)                                         | Local                                                                        |
  | --------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------- |
  | Analytics, all time         | Summary 9.6–21 s, trend 7–12 s, ranking 3.6–7.5 s      | Summary 1,685 → 276 ms, trend 683 → 59 ms, ranking 223 → 66 ms (150k events) |
  | Continue, backlog, rails    | Rails 0.5–0.8 s, three pages of movies 2.3 s, music 4.4 s | One-state page about 1 ms at 20k titles                                      |
  | Fitness totals, ranking     | 2.7 s, 1.6 s                                          | Catalog event aggregate 21,548 → 85 ms                                       |
  | Page load, catalog refresh  | Page load 10.2 s, catalog refresh 545 KB              | Catalog refresh 574,919 → 1,139 B                                            |
  | Suggestions                 | 0.6–9 s                                               | 10.5 → 0.43 ms (40k events)                                                  |
  | Fold drain                  | 45 min – 3 h                                          | 25-title Media replay: 75 → 3 host calls for short histories                 |
  | Cron                        | Script liveness 66–301 ms, prune 80–211 ms            | Script liveness 410 → under 3 ms (5,000 scripts)                             |
  | Writes                      | 0.6–1.8 s                                             | Code cache saves about 2–4 ms per sandbox run                                |

- Item 5b (background runs borrowing idle interactive capacity) was not implemented: no throughput gain
  at the default two workers, and the campaign showed a second sandbox lane can't fit a 2 GiB app
  container. Phase 1's admission rule replaces that question.

### #1889 (`migration-speed`, merged into `perf-follow-up`)

V10 migration only, including about 12 s of server boot:

| Dump        | Before | After  |
| ----------- | -----: | -----: |
| `file.sql`  |    48 s |   26 s |
| `file3.sql` | 2 m 24 s | 1 m 10 s |
| `file2.sql` | 8 m 51 s | 2 m 56 s |

`file4.sql` is corrupt and can't be restored. Phase 3 must not regress these.

### #1878 (`write-pipeline`, merged into `ultra-rewrite`)

Final real-data run on `file2` (319 users, largest library 14.7k members, shared 2-core host), p50
round trip with SQL time in brackets. The full table and causes are in item 11 of
`docs/write-pipeline-design.md` on that PR's branch.

| Largest library                              | Before            | `cf9610b664`      |
| -------------------------------------------- | ----------------: | ----------------: |
| Upcoming                                     | 626 (48) ms       | 1,351 (55) ms     |
| Activity                                     | 858 (45) ms       | 1,228 (50) ms     |
| Flat backlog / continue                      | 415 / 372 ms      | 479 / 445 ms      |
| Show backlog / continue                      | 665 / 660 ms      | 754 / 916 ms      |
| All-time analytics records                   | 9,465 ms          | 626 ms            |
| Owner's long show log                        | 1,947 (510) ms    | 3,055 (359) ms    |
| Owner's short show log                       | 1,610 (66) ms     | 2,726 (106) ms    |
| Four users at once, second user's long log   | 2,637 (951) ms    | 2,154 (254) ms    |

Other tenants used 0.9–1.1 cores during the `cf9610b664` probes, so SQL time is the fair comparison.

- **Interactive writes** on the migrated V1 clone (2 CPU / 4 GB, warm p50): review delete 121–138 ms,
  progress log 152–161 ms, show episode log 200–235 ms, workout save 197 ms (one exercise) and 286 ms
  (9 exercises, 35 sets).
- **Migration and drain (run 4, `file2`):** migration 61 min, fold drain 2 h 52 min for 3,145 fold jobs.
  `file3`'s drain took 72 min. Folds queue on the single background slot: about 45 min per 1,200 fold
  jobs on 2 shared cores.
- **Cron:** database time per 5-minute cron after the drain fell from 1.2 to 0.54 s.
- **Known limits that matter here:** a short show log spends about 250 ms planning its 10 RyotQL
  statements inside sandbox runs; with four users writing at once, background slot hold time rose
  (p50 179 → 318 ms) and short show logs reached 15–18 s. `reminders/recovery` and
  `global-provider-rate-limiting` e2e files are timing-sensitive under load.

[performance-follow-up.md](../performance-follow-up.md) has the host numbers at `4c64f50ae7` (writes 3–6×
slower than the local clone, about 2.7 sandbox runs and 760 ms of sandbox time per write, and the
four-user concurrency run).

## Where to measure

- **Measurement host: every number that counts.** The real V1 dumps live only there, and its two
  shared cores are what the 250 ms target is about. Access is in thread
  `34da0f1c-d086-4c85-8c7b-ddef7bae9c71`. Build images locally for linux/amd64, never on the host;
  touch only the measurement containers. The demo app and its database run on the same host: stop
  them only with the user's approval, start them again when done, and record in `baseline.md` whether
  they ran, since the #1887 campaign shows that changes read times.
- **Rerun the campaign's probes at the phase's starting commit.** The commits listed above change
  migration, fold scheduling and list reads, so the campaign's after side is not the starting point.
  Use its numbers to check that the rerun is in the same range, and explain any large gap.
- **Local Docker clone (2 CPU / 4 GB): direction only.** Use it for the size count, for checking that
  a new probe works before taking it to the host, and for quick checks during a phase. Never use it as
  the number a phase is compared against. Follow the performance doc's load rule: one heavy job at a
  time, after checking `uptime`.

## Baseline

Record these at the phase's starting commit and keep them in this directory as `baseline.md`. Take
host numbers from the measurement host, as described in [Where to measure](#where-to-measure):

- **Size.** Lines per category and area, using the same method as the README's table:
  `git ls-files -z | xargs -0 wc -l`, then classify paths. Tests are `.test.`, `.spec.`,
  `test-support`, `testing` and `e2e/`; drizzle `snapshot.json`, non-English message catalogs, lockfiles
  and markdown are counted separately.
- **Performance**, on the measurement host, same datasets as the performance doc. The first three
  probes and the fold drain repeat the #1887 campaign; the rest are new:
  - `e2e/src/api/perf/library-check.test.ts` (reads);
  - `e2e/src/api/perf/warm-writes.test.ts` (writes), including the multi-user run;
  - `e2e/src/api/perf/flow-probes.test.ts`;
  - fold drain time after migration, host calls per fold attempt, and sandbox and app container peak
    memory;
  - sandbox runs per write and `reserveRun` wait percentiles;
  - import throughput for one large import of each source family (generic plugin source and `data-json`);
  - backup export and restore time and peak memory
    (`kernel/backend/src/modules/backups/streaming-memory.workload.ts`);
  - V10 migration time on `file.sql`.

## Design note

Write `docs/one-way/design.md` describing the end state of every phase, building on each phase file's
**Target** and **Decisions**. It covers the interfaces the phases leave open: the resume job and
deferred wake-up in phase 2, the single change type and `commit` options in phase 3, the run-scoped
keys in phase 4, and the six definition helpers in phase 5. The user approves it before phase 1
starts.

The end state, one row per job:

| Job                         | One way                                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------------------ |
| Sandbox capacity            | One slot-based memory plan, one setting, one admission rule                                      |
| Background work             | The job queue dispatches, retries and recovers; the workflow engine only journals                |
| Running a plugin script     | `ScriptCalls` for every call; one journal, used only by workflows; one history row per background run |
| Writes                      | One change type, one `commit`, one set-based insert per table                                   |
| Data intake                 | One import pipeline; the kernel's data source is built like plugin sources                       |
| Account data formats        | One record schema, validator and reference mapper for backups and `data-json`                    |
| Plugin backend API          | Six kinds; one module per provider; one import path per environment                             |
| Internal tuning settings    | Constants                                                                                        |

## Done when

- `baseline.md` and `design.md` are committed in this directory.
- The user has approved `design.md`.
