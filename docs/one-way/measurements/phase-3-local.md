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
