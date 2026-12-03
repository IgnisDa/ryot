# Phase 5: Local Provider Probe

## Phase 5b

Measured on 3 Dec on the laptop (macOS, development sandbox), paired in one session. The base is the
5a head `b15dfbf35c` in a temporary worktree; the head is `17b8c44112`. One heavy job ran at a time,
and the 1-minute load average stayed between 2.7 and 5.3.

### Compiled bundles

Each plugin was built with `ryot plugin build` at each commit. The numbers come from the archive's
`compiled-backend` files. Each script compiles to one file, and no two scripts share a file.

| Plugin  | Measure                      |       Base |       Head | Head vs base |
| ------- | ---------------------------- | ---------: | ---------: | -----------: |
| Media   | Scripts                      |        224 |        135 |          −89 |
| Media   | Compiled bytes, all scripts  | 31,139,181 | 25,119,721 |       −19.3% |
| Media   | Provider scripts             |        141 |         52 |          −89 |
| Media   | Compiled bytes, providers    | 11,245,164 |  5,467,816 |       −51.4% |
| Media   | Median provider script bytes |     68,267 |    100,511 |       +47.2% |
| Media   | Median script bytes          |     99,934 |    132,712 |       +32.8% |
| Media   | Archive bytes                |  8,213,259 |  6,565,451 |       −20.1% |
| Fitness | Scripts                      |         36 |         30 |           −6 |
| Fitness | Compiled bytes, all scripts  |  4,523,867 |  4,335,970 |        −4.2% |
| Fitness | Provider scripts             |          9 |          3 |           −6 |
| Fitness | Compiled bytes, providers    |    343,225 |    147,894 |       −56.9% |
| Fitness | Median provider script bytes |     31,347 |     41,628 |       +32.8% |
| Fitness | Archive bytes                |  1,479,401 |  1,428,429 |        −3.4% |

- **Fewer, larger provider modules.** A provider module carries one copy of the vendor helpers for
  all its operations, so provider bytes halve. Each module is larger than any one of the
  per-operation scripts it replaces.
- **Median script size rises because of the mix.** Most of the small per-operation scripts are gone,
  so the remaining scripts are on average larger. The largest script is unchanged (376,911 bytes for
  media, 268,513 for fitness).

### Provider call latency

`e2e/src/api/perf/provider-calls.test.ts` with `RUN_PROVIDER_PERF=1` calls provider search through
`entityProviders.search` on the shared e2e harness. It uses two local providers that make no network
calls: `genre.media-catalog` (query `rock`) and `exercise-target.fitness-catalog` (query `chest`).

- **Cold** is the first search on a freshly started server.
- **Warm** is the p50 of the searches that follow: 25 in the first round, 40 in the next two.

Base and head alternated over three rounds. The table shows the median of the three rounds.

| Provider                          | Base cold | Head cold | Cold vs base | Base warm p50 | Head warm p50 | Warm vs base | Gate |
| --------------------------------- | --------: | --------: | -----------: | ------------: | ------------: | -----------: | ---- |
| `genre.media-catalog`             |     93 ms |     86 ms |        −7.5% |       35.7 ms |       36.8 ms |        +3.1% | pass |
| `exercise-target.fitness-catalog` |     36 ms |     38 ms |        +5.6% |       33.2 ms |       34.5 ms |        +3.9% | pass |

Per-round values (cold ms / warm p50 ms):

| Round | Base media | Head media | Base fitness | Head fitness |
| ----: | ---------- | ---------- | ------------ | ------------ |
|     1 | 82 / 36.8  | 86 / 38.4  | 36 / 33.2    | 37 / 34.8    |
|     2 | 93 / 35.3  | 72 / 36.8  | 37 / 33.4    | 38 / 34.4    |
|     3 | 101 / 35.7 | 95 / 36.6  | 35 / 33.0    | 38 / 34.5    |

- **Warm calls: about 1.2 ms slower (+3–4%), consistent across rounds and below the 10% gate.** Two
  likely causes:
  - Each call now decodes the `{ operation, input }` envelope and selects the operation.
  - Each call loads a larger provider module: fitness's grows from 31 KiB to 41 KiB.
- **Cold calls: within noise.** For media, cold calls vary by ±15 ms between rounds, which is more
  than the difference between base and head.
