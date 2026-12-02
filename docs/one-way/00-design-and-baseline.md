# Phase 0: Design Note And Baseline

No production code changes in this phase.

## Numbers that already exist

Read these before measuring anything. Reuse them where they cover the same probe, dataset and commit
range, and measure only what is missing.

### #1887 (`perf-follow-up`, open)

- **Its host campaign is the baseline to use.** It measures `2d9c99a141` against `b1138f43d6` on the
  measurement host, with `ultra-rewrite` as the baseline, including fold-drain time and sandbox memory.
  At the time of writing the PR body still lists it as to do. If it has landed, take its numbers as the
  phase 0 host baseline; if not, run it as specified there. Neither commit includes #1888 or #1889.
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
  at the default two workers. Phase 1's admission rule replaces that question.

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

## Baseline

Record these at the phase's starting commit and keep them in this directory as `baseline.md`. Take
host numbers from #1887's campaign where it covers them:

- **Size.** Lines per category and area, using the same method as the README's table:
  `git ls-files -z | xargs -0 wc -l`, then classify paths. Tests are `.test.`, `.spec.`,
  `test-support`, `testing` and `e2e/`; drizzle `snapshot.json`, non-English message catalogs, lockfiles
  and markdown are counted separately.
- **Performance**, on the local 2 CPU / 4 GB clone and the measurement host, same datasets as the
  performance doc:
  - `e2e/src/api/perf/library-check.test.ts` (reads);
  - `e2e/src/api/perf/warm-writes.test.ts` (writes), including the multi-user run;
  - `e2e/src/api/perf/flow-probes.test.ts`;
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
