# Phase 2: Local Import Probe

Measured on 2 Dec at the phase 2b head (`1f8e3a6dfd`, phases 1, 2a, 2b and 6a in), on the laptop
(macOS, development sandbox) with the shared e2e harness, `RUN_IMPORT_PERF=1`, 3 samples with a fresh
user each and the default 3,201 rows. No other heavy job ran; the 1-minute load average was below 3 at
the start. The baseline is the phase 0 "Synthetic, local e2e harness" table in
[baseline.md](../baseline.md), measured at `03dfcd87df` on the same machine.

| Source family                                                      | Records | Baseline p50 | Phase 2 p50 | Change | Phase 2 max | Records/s |
| ------------------------------------------------------------------ | ------: | -----------: | ----------: | -----: | ----------: | --------: |
| Plugin source: Fitness OpenScale CSV                               |   3,201 |   181,963 ms |  150,881 ms | −17.1% |  158,354 ms |      21.2 |
| `data-json`: 1 entity, 3,201 events                                |   3,202 |     7,349 ms |    6,724 ms |  −8.5% |    7,254 ms |     476.2 |
| `data-json`: 1,067 entities, each with a relationship and an event |   3,202 |    47,749 ms |   42,317 ms | −11.4% |   43,308 ms |      75.7 |

No family is slower than the baseline, so no paired run at `d02ab9b43a` was needed. The baseline was
taken before phase 1, so these changes cover phases 1 and 2 together, not phase 2 alone.
