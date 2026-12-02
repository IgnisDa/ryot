# Phase 3: Local Import Probe

## Phase 3a

Measured on 3 Dec at the phase 3a head (`e8d427f828`, phases 1, 2, 3a and 6a in), on the laptop
(macOS, development sandbox) with the shared e2e harness, `RUN_IMPORT_PERF=1`, 3 samples with a fresh
user each and the default 3,201 rows. No other heavy job ran; the 1-minute load average was 3.4 at the
start and 3.1 at the end. Phase 2 is [phase-2-local.md](phase-2-local.md); the baseline is the phase 0
"Synthetic, local e2e harness" table in [baseline.md](../baseline.md).

| Source family                                                      | Records | Baseline p50 | Phase 2 p50 | Phase 3a p50 | vs phase 2 | vs baseline | Phase 3a max | Records/s |
| ------------------------------------------------------------------ | ------: | -----------: | ----------: | -----------: | ---------: | ----------: | -----------: | --------: |
| Plugin source: Fitness OpenScale CSV                               |   3,201 |   181,963 ms |  150,881 ms |   153,205 ms |      +1.5% |      −15.8% |   163,569 ms |      20.9 |
| `data-json`: 1 entity, 3,201 events                                |   3,202 |     7,349 ms |    6,724 ms |     7,286 ms |      +8.4% |       −0.9% |     7,337 ms |     439.5 |
| `data-json`: 1,067 entities, each with a relationship and an event |   3,202 |    47,749 ms |   42,317 ms |    44,976 ms |      +6.3% |       −5.8% |    45,520 ms |      71.2 |

No family is slower than the baseline. Phase 3a changes how a commit is routed and typed, not the
statements it runs, so the differences from phase 2 are more likely run-to-run variation (this run
started at a higher load) than a cost of the change. A paired run of the phase 2 head on the same
machine would settle that; none was taken.

## Phase 3b

Measured on 3 Dec at the phase 3b head (`17a2da22a6`) and, in the same session on the same laptop,
at the phase 2 head (`4c57723161`) in a temporary worktree, one heavy job at a time. The 1-minute
load average stayed between 1.9 and 5.7 throughout.

### Import probe (paired)

`e2e/src/api/perf/imports.test.ts` with `RUN_IMPORT_PERF=1`, 3 samples with a fresh user each and the
default 3,201 rows, through the shared e2e harness.

| Source family                                                      | Phase 2 p50 | Phase 3b p50 |   Change | Phase 3b max | Records/s | Gate |
| ------------------------------------------------------------------ | ----------: | -----------: | -------: | -----------: | --------: | ---- |
| Plugin source: Fitness OpenScale CSV                               |  153,360 ms |   154,426 ms |    +0.7% |   161,530 ms |      20.7 | pass |
| `data-json`: 1 entity, 3,201 events                                |    7,265 ms |     7,292 ms |    +0.4% |     7,337 ms |     439.1 | pass |
| `data-json`: 1,067 entities, each with a relationship and an event |   44,463 ms |    44,932 ms |    +1.1% |    45,513 ms |      71.3 | pass |

The paired run settles 3a's open question: `data-json` events measure 7,265 ms at phase 2 and
7,292 ms at phase 3b in the same session, so 3a's +8.4% against phase 2's earlier run was run-to-run
variation. An earlier head run in this session, with 1,000 rows per insert statement, measured
155,017, 7,233 and 41,763 ms.

### Backup workload (paired)

`kernel/backend/src/modules/backups/streaming-memory.workload.ts`, one fresh process per size, run
through `captureTestProcess` with `testFileDatabaseEnvironment` as `streaming-memory.test.ts` does.
Times are between the workload's phase logs; peak RSS is the process lifetime peak. Medians of 2 runs
at phase 2 and at the phase 3a head (`c1db1d9fed`), and of 3 at phase 3b.

| Phase                     | 5,000: phase 2 | 3a | 3b | 3b vs phase 2 | 10,000: phase 2 | 3a | 3b | 3b vs phase 2 |
| ------------------------- | -------------: | -: | -: | ------------: | --------------: | -: | -: | ------------: |
| Seed (SQL fixture)        | 1.2 s | 1.2 s | 1.4 s | +12% | 2.4 s | 2.5 s | 2.5 s | +5% |
| Export snapshot           | 6.2 s | 6.7 s | 6.6 s | +7% | 15.8 s | 16.6 s | 16.7 s | +6% |
| Write archive             | 0.9 s | 0.9 s | 0.9 s | +4% | 1.8 s | 1.8 s | 1.8 s | 0% |
| Validate archive          | 0.8 s | 0.8 s | 0.8 s | +3% | 1.6 s | 1.6 s | 1.6 s | +1% |
| Stage restore             | 3.4 s | 3.4 s | 4.0 s | +17% | 6.9 s | 7.3 s | 7.5 s | +8% |
| Restore                   | 11.0 s | 11.3 s | 7.1 s | **−36%** | 22.5 s | 23.3 s | 16.5 s | **−27%** |
| Post-restore checks       | 0.1 s | 0.1 s | 0.1 s | — | 25.4 s | 25.8 s | 29.0 s | +14% |
| Whole process             | 24.6 s | 25.5 s | 21.9 s | −11% | 77.6 s | 80.0 s | 77.6 s | 0% |
| Peak RSS                  | 334 MiB | 362 MiB | 389 MiB | +16% | 372 MiB | 391 MiB | 357 MiB | −4% |

Raw runs: 5,000 peak RSS 338/330 (phase 2), 366/359 (3a), 426/389/316 (3b); 10,000 post-restore
checks 25.7/25.1, 25.1/26.4 and 40.5/29.0/26.2 s.

Gate verdicts:

- **Restore: pass**, 27–36% faster. It inserts each staged page's entities, translations,
  relationships, reminders and events through the repositories' `insertMany` instead of row by row.
- **Whole process: pass** (−11% and 0%).
- **Peak RSS at 5,000, +16%: explained, not caused by 3b.**
  - The spread within one tree (316–426 MiB at 3b) is wider than the difference between trees.
  - In two of the three 3b runs the peak was set while validating or staging the archive, which 3b
    does not touch. Phase 3a, which changes neither, already measured +8%.
  - At 10,000 entities 3b is 4% lower.
  - With 1,000 rows per insert statement, restore itself raised the peak to as much as 481 MiB, in
    4 of 8 runs. 3b therefore batches 100 rows per statement. With that, restore stays within a few
    MiB of the validation phase's high-water mark (at most 389 MiB).
- **Seed, snapshot and staging at 5,000 (+7% to +17%): explained.** This code is unchanged. The third
  3b run started at a higher load (3.6) and was slower in every phase, including seed, snapshot and
  staging.
- **Post-restore checks at 10,000 (+14%): explained.** These are the workload's own verification
  queries, not restore. They self-join 10,000 relationships on a JSON property, and they took about
  40 s in every run with 1,000-row statements but 26–29 s in two of the three final runs. The likely
  cause is when the freshly inserted tables get analyzed now that restore finishes 6–7 s sooner. This
  was not verified with query plans.
