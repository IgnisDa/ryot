# Phase 4: Local Import Probe

## Phase 4a

Measured on 3 Dec on the laptop (macOS, development sandbox) with the shared e2e harness,
`RUN_IMPORT_PERF=1`, 3 samples with a fresh user each and the default 3,201 rows, one heavy job at a
time. The phase 3b numbers are the paired head column in [phase-3-local.md](phase-3-local.md), from an
earlier session on the same machine; this run is not paired.

`e2e/src/api/perf/imports.test.ts` ran three times:

- **First:** at `e3d1785541`, before the review fixes. The 1-minute load average was 3–4.
- **Re-run:** the `data-json` test alone (`-t 'data JSON'`) at the same commit, right after.
- **Final:** at the 4a head, `33582e6375`. The load average was between 2.2 and 3.7.

| Source family                                                      | Phase 3b p50 | 4a first p50 | 4a re-run p50 | 4a final p50 | Final vs 3b |  Final max | Records/s | Gate |
| ------------------------------------------------------------------ | -----------: | -----------: | ------------: | -----------: | ----------: | ---------: | --------: | ---- |
| Plugin source: Fitness OpenScale CSV                               |   154,426 ms |   148,105 ms |             — |   153,058 ms |       −0.9% | 159,657 ms |      20.9 | pass |
| `data-json`: 1 entity, 3,201 events                                |     7,292 ms |     6,869 ms |      6,917 ms |     6,749 ms |       −7.4% |   6,784 ms |     474.4 | pass |
| `data-json`: 1,067 entities, each with a relationship and an event |    44,932 ms |    54,275 ms |     41,184 ms |    43,339 ms |       −3.5% |  43,816 ms |      73.9 | pass |

- **`data-json` graph, first run (+21%): run-to-run variation, not a cost of 4a.**
  - 4a does not change the path `data-json` takes. `data-workflow.ts` only gains the empty run-key
    branch in `importItemCommit`.
  - The re-run at the same commit measured 41,184 ms, and the final run 43,339 ms. Both are below
    phase 3b.
  - In the first run, the graph family was measured last, right after the OpenScale samples, while
    their background work may still have been running.
- **OpenScale: unchanged, as expected.** Batching only commits event-only items: no entities,
  relationships or memberships. Every OpenScale item creates its own measurement entry entity and
  matches its metric entities, so none of them is event-only and each still commits alone. The
  family's ±4% across the two full runs is within the noise of earlier phases.
  - For this family to benefit, the fitness plugin would have to declare each metric once under a run
    key. Readings would then name metrics by `{ runKey }`. Even then, each reading's own entry entity
    keeps its item from being event-only.
- **`data-json`: not yet batched by the generic pipeline.** Moving it onto that pipeline is phase 4b,
  where these two families will measure it.

## Phase 4b

Measured on 3 Dec on the same laptop, paired in one session: the base is the 4a head `e2bcf3520a` in
a temporary worktree, the head is this checkout. One heavy job at a time; the 1-minute load average
stayed between 1.5 and 3.

### Import probe

`e2e/src/api/perf/imports.test.ts` with `RUN_IMPORT_PERF=1`, 3 samples with a fresh user each and the
default 3,201 rows. Base and head ran back to back; the final head's `data-json` families were measured
again later in the session (`-t "data JSON"`), after the chunk cap below.

| Source family                                                      |   Base p50 |   Base max | Base records/s |   Head p50 |   Head max | Head records/s | Head vs base | Gate |
| ------------------------------------------------------------------ | ---------: | ---------: | -------------: | ---------: | ---------: | -------------: | -----------: | ---- |
| Plugin source: Fitness OpenScale CSV                               | 154,912 ms | 159,988 ms |           20.7 | 152,885 ms | 158,776 ms |           20.9 |        −1.3% | pass |
| `data-json`: 1 entity, 3,201 events                                |   6,802 ms |   7,370 ms |          470.7 |   6,801 ms |   6,980 ms |          470.8 |         0.0% | pass |
| `data-json`: 1,067 entities, each with a relationship and an event |  43,317 ms |  44,333 ms |           73.9 |  37,536 ms |  37,984 ms |           85.3 |       −13.3% | pass |

The OpenScale head is `ae3f204847`; the `data-json` heads are `7e01e2dc23`. Earlier head measurements,
kept for the record:

| Head state                                                               | Events p50 | Graph p50 | Samples |
| ------------------------------------------------------------------------ | ---------: | --------: | ------: |
| `195bbfaa67`: `data-json` first on the generic pipeline                  |   7,854 ms | 59,544 ms |       3 |
| Diagnostic build with temporary timing logs                              |   8,589 ms | 50,719 ms |       1 |
| Ready entities before relationships before events, 1,000-item chunks     |   7,067 ms | 25,370 ms |       1 |
| Plus concurrent captures per page, confirmations only for plugin sources |   6,470 ms | 25,506 ms |       1 |
| `ae3f204847`: all of the above, before the chunk cap                     |   6,746 ms | 25,892 ms |       3 |

- **First generic run: events +15.5%, graph +37%.** The graph document became 33 chunks of mixed
  entities, relationships and events, and each durable call replays the kernel workflow (80–240 ms
  each). Every apply result also carried per-operation event confirmations that only plugin sources
  read, which grew the journal.
- **Fixes, all in the shared pipeline:**
  - `validateRecords` releases ready entities before relationships before events, so events land in
    the same event-only commits.
  - A chunk holds up to 1,000 items and 1,000 failures.
  - The `data-json` workflow captures a page's chunks together and applies them in order.
  - Apply results carry event confirmations only for plugin sources.
  - Batch reconciliation reads a chunk's recorded outcomes in one query.
- **Chunk cap: graph 25,892 → 37,536 ms.** A run's progress, and so where cancellation stops it, moves
  a chunk at a time. With 1,000-item chunks the 120 entities of the import durability e2e landed in
  one chunk, the run completed before the test could cancel it, and progress no longer advanced in
  the Data import's 50-record steps. A chunk now holds at most 50 entities and relationships, which
  commit one by one anyway; batched event items keep the 1,000-item cap, so the events family is
  unchanged.
- **OpenScale: unchanged.** Its items are not event-only, so batching does not apply to them.

### Backup workload

`kernel/backend/src/modules/backups/streaming-memory.workload.ts` with 5,000 entities, run through a
temporary test wrapper (deleted) that printed each phase's timestamp and the process's peak RSS. Six
runs per side, alternating base and head. Seconds are the time spent reaching each phase.

| Run         | Seeded | Snapshot | Archive | Validated | Staged | Restored | Whole | Peak RSS |
| ----------- | -----: | -------: | ------: | --------: | -----: | -------: | ----: | -------: |
| Base 1      |   1.22 |     6.12 |    0.90 |      0.81 |   3.32 |     6.26 | 18.70 |  341 MiB |
| Base 2      |   1.20 |     6.10 |    0.92 |      0.79 |   3.34 |     6.35 | 18.78 |  344 MiB |
| Base 3      |   1.20 |     6.18 |    0.92 |      0.84 |   3.34 |     6.28 | 18.82 |  334 MiB |
| Base 4      |   1.21 |     6.10 |    0.87 |      0.81 |   3.35 |     6.26 | 18.67 |  388 MiB |
| Base 5      |   1.21 |     6.35 |    0.93 |      0.81 |   3.54 |     6.48 | 19.38 |  416 MiB |
| Base 6      |   1.22 |     6.14 |    0.92 |      0.81 |   3.39 |     6.33 | 18.87 |  419 MiB |
| Head 1      |   1.21 |     6.21 |    0.89 |      0.79 |   3.37 |     6.27 | 18.79 |  280 MiB |
| Head 2      |   1.23 |     6.26 |    0.94 |      0.82 |   3.39 |     6.28 | 18.97 |  411 MiB |
| Head 3      |   1.21 |     6.29 |    0.93 |      0.81 |   3.38 |     6.33 | 19.01 |  392 MiB |
| Head 4      |   1.20 |     6.13 |    0.88 |      0.80 |   3.38 |     6.30 | 18.75 |  332 MiB |
| Head 5      |   1.22 |     6.26 |    0.93 |      0.81 |   3.36 |     6.25 | 18.89 |  346 MiB |
| Head 6      |   1.21 |     6.20 |    0.91 |      0.81 |   3.37 |     6.33 | 18.87 |  381 MiB |
| Base median |   1.21 |     6.13 |    0.92 |      0.81 |   3.35 |     6.30 | 18.80 |  366 MiB |
| Head median |   1.21 |     6.23 |    0.92 |      0.81 |   3.37 |     6.29 | 18.88 |  364 MiB |

Restore is unchanged (6.29 s against 6.30 s) and the whole run is 0.4% slower; both pass the gate. Peak
RSS is reached during archive validation on both sides and varies by ±20% between runs of the same
commit; the medians match. The first three pairs alone put the head median at 392 MiB against 341 MiB,
which is why three more pairs ran.

### Backup workload after shared record decoding

Restore now decodes entity, relationship and event rows with `data-json`'s per-record decoders
(`ef4fab0d19`). Same workload and wrapper, 3 runs per side alternating with `e2bcf3520a`, measured
later on 3 Dec; the 1-minute load average stayed between 1.4 and 2.9.

| Run         | Seeded | Snapshot | Archive | Validated | Staged | Restored | Whole | Peak RSS |
| ----------- | -----: | -------: | ------: | --------: | -----: | -------: | ----: | -------: |
| Base 1      |   1.23 |     6.18 |    0.88 |      0.82 |   3.50 |     6.39 | 19.06 |  422 MiB |
| Base 2      |   1.22 |     6.14 |    0.88 |      0.81 |   3.35 |     6.33 | 18.79 |  333 MiB |
| Base 3      |   1.21 |     6.21 |    0.90 |      0.81 |   3.34 |     6.48 | 19.00 |  310 MiB |
| Head 1      |   1.22 |     6.21 |    0.89 |      0.81 |   3.44 |     6.41 | 19.03 |  345 MiB |
| Head 2      |   1.21 |     6.28 |    0.88 |      0.81 |   3.44 |     6.40 | 19.07 |  343 MiB |
| Head 3      |   1.21 |     6.26 |    0.90 |      0.81 |   3.42 |     6.48 | 19.15 |  333 MiB |
| Base median |   1.22 |     6.18 |    0.88 |      0.81 |   3.35 |     6.39 | 19.00 |  333 MiB |
| Head median |   1.21 |     6.26 |    0.89 |      0.81 |   3.44 |     6.41 | 19.07 |  343 MiB |

Restore is 0.3% slower and the whole run 0.4%; peak RSS is 3% higher, inside the ±20% spread between
runs of one commit seen above. All pass the gate.
