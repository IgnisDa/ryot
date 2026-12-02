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
