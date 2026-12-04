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

## Bundle regression fix

Measured on 4 Dec on the laptop (macOS, development sandbox), paired in one session. The base is the
phase 3 head `8f95f1b979` in a temporary worktree. "Before" is `6c9bd4da57`; "fix" is the working tree
of the bundle fix. One heavy job ran at a time, and the 1-minute load average stayed between 1.3
and 4.4.

### Cause

Every compiled sandbox script bundles the modules it reaches, except the runtimes in
`SANDBOX_RUNTIME_REGISTRY`. Three imports pulled contract schema graphs into scripts:

- **`executeRyotqlRecipe` from `@ryot-app/plugin-backend-sdk/core` (phase 5c).** Its defining module,
  `core/ryotql.ts`, also builds `executeRyotqlArgsSchema = Schema.Tuple([PluginExecutionRequest])` at
  top level. A script that used the helper kept that statement and the contract RyotQL request,
  authored-document and app-schema graph behind it: `property-schema`, `property-values`,
  `ryotql/language`, `ryotql/authored` and 17 more modules, about 67 KB of code per script before its
  source map. Before 5c the helper came from the `ryotql` runtime. 40 of 110 comparable scripts were
  affected, among them every operation and automation that reads through a recipe and both folds.
- **Any import from `@ryot-app/plugin-kit/schema`.** Plugin Kit did not declare itself free of side
  effects, so a script importing one symbol evaluated every contract module the entry re-exports.
  Phase 4 added `DataRecordEntry` (`data-records/records`, 4 KB of code) to the entry, and 5c added
  `EntitySyncState`, `RatingScale` and the asset locators. 82 scripts carried `data-records`.
- **Media push automations (phase 5b).** Radarr, Sonarr and Jellyfin push import their integration
  provider for their trigger. It lived in `integrations/providers.ts`, whose source-provider table
  (10 KB of code) is built at top level, so each push automation carried it.

The 6b SDK helpers, the media `lib/` helpers and the `effect` and `manifest` entries pull in no
contract graph of their own. After the fix, the modules scripts still carry beyond base are the
definitions' own declarations from 5a and 5b (operation envelope, automation triggers, import sources,
provider inputs) and small 6b plugin modules such as `imports/isbn-book-csv` and `lib/host`.

### Fix

- `executeRyotqlRecipe` and `RyotqlRecipeDecodeError` are defined in
  `@ryot-app/plugin-backend-sdk/ryotql-execution`, a core-tier runtime marked `sdkInternal` in the
  registry. `/core` re-exports it by that specifier, so plugins still import the helper from `/core`
  while compiled scripts import it from the shared runtime. Plugin sources cannot import the entry.
- `@ryot-app/plugin-kit` declares `"sideEffects": false`, as the backend SDK already does.
- The push providers and their setting builders moved to `integrations/push-providers.ts` and
  `integrations/provider-settings.ts`.

### Compiled bundles

Each plugin was built with `ryot plugin build`. Sizes are the archive's `compiled-backend` files,
including their inline source maps.

| Plugin  | Scripts         | Base (`8f95f1b979`) |     Before |        Fix | Fix vs base | Before vs base |
| ------- | --------------- | ------------------: | ---------: | ---------: | ----------: | -------------: |
| Media   | All             |    30,091,025 (224) | 28,043,255 | 21,269,972 |      −29.3% |          −6.8% |
| Media   | Non-provider    |     18,834,778 (80) | 22,258,866 | 17,460,888 |       −7.3% |         +18.2% |
| Media   | Providers       |    11,256,247 (144) |  5,784,389 |  3,809,084 |      −66.2% |         −48.6% |
| Fitness | All             |      4,335,656 (36) |  6,037,888 |  3,736,910 |      −13.8% |         +39.3% |
| Fitness | Non-provider    |      3,992,431 (27) |  5,888,347 |  3,604,084 |       −9.7% |         +47.5% |
| Fitness | Providers       |         343,225 (9) |    149,541 |    132,826 |      −61.3% |         −56.4% |
| Media   | Archive (`zip`) |           7,996,105 |          – |  5,710,328 |      −28.6% |              – |
| Fitness | Archive (`zip`) |           1,441,922 |          – |  1,314,794 |       −8.8% |              – |

Median script bytes by kind:

| Kind                |    Base |  Before |     Fix |
| ------------------- | ------: | ------: | ------: |
| Media automations   | 104,361 | 251,578 | 108,026 |
| Media operations    | 159,342 | 275,521 | 139,342 |
| Media imports       | 328,142 | 332,974 | 307,593 |
| Media integrations  | 332,406 | 338,345 | 313,416 |
| Media workflows     | 156,930 | 140,030 | 130,137 |
| Fitness operations  | 127,062 | 259,790 | 105,893 |
| Fitness automations | 105,695 | 110,786 |  95,598 |

Largest changes against base:

| Script                                         |    Base |  Before |     Fix | Fix vs base |
| ---------------------------------------------- | ------: | ------: | ------: | ----------: |
| media `media-fold.sandbox.ts`                  | 328,601 | 435,744 | 321,502 |       −2.2% |
| fitness `exercise-records.sandbox.ts`          | 179,598 | 286,678 | 172,546 |       −3.9% |
| media `operations/media-review-delete`         | 163,935 | 294,133 | 142,256 |      −13.2% |
| fitness `operations/workout-editor-save`       | 197,307 | 327,944 | 182,489 |       −7.5% |
| media `automations/sonarr-push` (worst common) | 103,802 | 251,587 | 112,088 |       +8.0% |
| media `providers/music/youtube-music/history`  |  67,183 | 141,181 | 109,624 |      +63.2% |

- **No script is more than 10% larger than at base, with one exception.** Of the 110 scripts present
  on both sides, 109 are within +8.0%.
- **The exception is `youtube-music/history`, a phase 5a kind change.** At base it was a plain script;
  it is now a `defineOperation`, whose `{ output, changes? }` envelope carries the contract change-set
  schemas every other operation already carried at base. It belongs to the YouTube Music provider
  directory: that provider's scripts total 311,307 bytes at base and 174,812 now (−43.8%).
- **Per provider, all 55 merged provider modules are smaller than the per-operation scripts they
  replace**; the closest is `person/openlibrary` at −41.1%.

### Module evaluation micro-measure

No local probe exercises folds, operations or automations; the phase 5b provider probe calls only
`genre.media-catalog` and `exercise-target.fitness-catalog`, whose modules this regression did not
touch, and it does not exist at the base commit. As a proxy for the per-attempt guest cost, a scratch
Node 24 (V8) script resolved each tree's runtime payload through its import map, loaded the runtimes
once, then imported each compiled script 210 times under fresh URLs. The table shows the median of
the last 200 imports (parse, compile and top-level evaluation), with base, before and fix alternated
over three rounds; rounds agreed within 0.16 ms.

| Script                                   |    Base |  Before |     Fix | Fix vs base |
| ---------------------------------------- | ------: | ------: | ------: | ----------: |
| media `media-fold.sandbox.ts`            | 4.26 ms | 5.86 ms | 4.25 ms |       −0.2% |
| fitness `exercise-records.sandbox.ts`    | 2.72 ms | 4.16 ms | 2.63 ms |       −3.3% |
| media `operations/media-review-delete`   | 2.64 ms | 4.62 ms | 2.33 ms |      −11.7% |
| fitness `operations/workout-editor-save` | 2.55 ms | 4.49 ms | 2.29 ms |      −10.2% |
| media `automations/review-created`       | 1.50 ms | 3.47 ms | 1.54 ms |       +2.7% |
| media `automations/sonarr-push`          | 1.62 ms | 3.83 ms | 1.75 ms |       +8.0% |

Before the fix each module cost 1.4–2.3 ms more to load in V8; the fix returns every one to within
0.13 ms of base. This is V8 in Node, not the sandbox: it shows the direction and the relative size of
the module cost, not the host's guest milliseconds per attempt.

## Pin clearing

Measured on 4 Dec on the laptop, in the same session as the bundle regression fix, on the unchanged
`6c9bd4da57` statement, with `EXPLAIN (ANALYZE, BUFFERS, WAL)` on PostgreSQL 18 (`postgres:18-alpine`
with the repository's migrations). Prepared statements were forced to generic plans, as the server's
prepared statements end up. The table held 290,000 runs: 44,166 pinned, 4,833 of them failed runs
with expired pins, interleaved every 60th run so each candidate sits on its own heap page. "Old" is
the statement before `c6db2865fb` (`id in (candidates) and <recheck>`); "current" locks the
candidates `for update` and updates `id = any(array(...))`.

| Case                    | Old                    | Current                |
| ----------------------- | ---------------------- | ---------------------- |
| 100 to clear, warm      | 2.53–2.86 ms (5 × 10)  | 2.28–3.55 ms (5 × 10)  |
| 100 to clear, cold      | 6.9–10.4 ms first call | 5.6–7.6 ms first call  |
| Nothing to clear        | 0.037–0.042 ms         | 0.024–0.026 ms         |
| WAL per 100 cleared     | 1,096 records, 1.63 MB | 1,196 records, 1.64 MB |
| Buffers per 100 cleared | 3,026 hit, 242 read    | 3,050 hit, 244 read    |

Cold runs dropped the page cache in the Colima VM and restarted PostgreSQL before each fresh copy
of the table, then ran three calls.

- **Both statements do the same writes:** per call of 100 rows, about 280 dirtied pages and 270
  full-page images after a checkpoint, and every row writes new entries in all 9 indexes, because
  clearing the indexed pin rules out HOT updates. The lock pass adds one `LockRows` step, 100 lock
  WAL records (+0.3% of WAL bytes) and 24 buffer hits.
- **The current statement is not slower in either case here.** Cold, its first call was faster in 6
  of 7 rounds over two sessions. With nothing to clear it stays on the primary key; on the unit test's distribution
  the old statement plans a sequential scan.
- **The host's 46 ms is three calls with one at 95.4 ms;** the other two averaged about 21 ms, base's
  mean. A single slow call (I/O or a checkpoint) explains the mean, not the statement shape.
- **Dropping the lock does not pay.** Updating by key with a recheck on the expiry or the pin lets the
  planner scan the pinned runs again; the plan-shape test caught this. Without any recheck it
  measured the same as the current statement (cold first call 6.4–7.2 ms). The statement is unchanged.

## Sandbox-time sweep and provider calls

Measured on 4 Dec on the laptop (macOS, native `ryot-sandboxd` built by each checkout), against the
phase 3 head `8f95f1b979` in a temporary worktree. A scratch harness sent each compiled module to its
checkout's sidecar as a definition run and answered host calls from a fixed reply table, so both
sides got identical replies. Guest time is run frame to `done` minus host-reply time, for cold runs
(fresh sidecar per sample) and warm runs (one sidecar, two discarded warm-ups); the guest's own
`executionMs` agreed in direction everywhere.

### Sweep at `8d91c621f2`

- **Load sweep:** every compiled script of both plugins, 123 cases, with an input that fails
  decoding after the module is evaluated, so the run measures loading. 20 samples, then 60 for the
  16 cases flagged over +5%.
- **Run fixtures:** 29 cases with inputs and host replies recorded from the plugin tests: folds
  (media history, 1 and 25 subjects, replay and update; exercise records), operations (activity log,
  review delete and update, workout set, exercise and editor save), the consumption policy, the
  review-created and Radarr/Sonarr push automations, TMDB trending, and provider details, search,
  related, resolve, translate and assets for TMDB, AniList and Open Library. 30 samples.
- Snapshot tiers were the same on both sides for every script.

| Kind                                                  | Head vs base, cold / warm |
| ----------------------------------------------------- | ------------------------: |
| TMDB movie and show `assets`                          |         +22% to +35% both |
| AniList `search` / `translate`                        |               +4% to +11% |
| Open Library `resolve` / `search`                     |                +6% to +8% |
| Radarr push                                           |                 +5% / +8% |
| TMDB details, search, related, translate              |              −11% to −19% |
| Folds, operations, consumption policy, review-created |                within ±5% |

Two runs failed identically on both sides and were dropped: TMDB show `details` hits the HTTP call
limit with the recorded replies, and the 25-subject media history replay hits the 64 MiB heap.

### Causes and fixes

- **TMDB trending in the shared provider file.** `movie/tmdb/shared.ts` and `show/tmdb/shared.ts`
  exported the trending runner, whose output schema imports `contracts/workflows`, and through it
  the automation lifecycle contract (about 20 KB of code). Every TMDB call bundled it. The trending
  operations now define themselves in `trending.sandbox.ts`.
- **Push providers.** Each push automation imported `integrations/push-providers.ts`, which declares
  all three push providers. Each automation now declares its own.
- **Merged provider modules.** A provider compiled to one module carrying every operation, so asset
  sync evaluated details, search and translate code it never runs. A TMDB show build with only
  `assets` brought cold time back to base. The provider is still one `defineProvider`; the compiler
  now builds one module per declared operation (see the
  [compiler](../../../packages/plugin-backend-compiler/README.md#execution-metadata) and the
  [provider bindings](../../../kernel/backend/src/modules/entities/providers/README.md#operation-bindings)).

### Interleaved A/B on the flagged cases

13 cases, 6 rounds of 10 samples per side (60 each), base and head alternating every round with the
order reversed on odd rounds. The 1-minute load average stayed between 2.4 and 3.5. "Fix" is the two
module fixes on the merged provider modules; "per-op" adds per-operation provider modules. Sizes
include inline source maps.

| Case                               | Base KB | Fix KB | Per-op KB | Fix cold | Fix warm | Per-op cold | Per-op warm |
| ---------------------------------- | ------: | -----: | --------: | -------: | -------: | ----------: | ----------: |
| AniList `search`                   |      70 |     79 |        52 |    +5.4% |   +10.8% |       −4.9% |       −5.1% |
| AniList `translate`                |      70 |     79 |        50 |    +3.3% |    −0.1% |       −6.8% |       −1.8% |
| Open Library `resolve`             |      57 |     66 |        39 |    +7.0% |    −2.5% |       −1.3% |       −0.3% |
| TMDB movie `assets`                |      45 |     97 |        48 |    +3.2% |    +1.2% |       −1.1% |       −0.1% |
| TMDB show `assets`                 |      49 |    126 |        52 |   +13.1% |   +14.9% |       −3.9% |       −0.8% |
| fitness `workout-set`              |     119 |     98 |        98 |    +5.6% |    −5.5% |       −7.9% |      −10.8% |
| media history, 25 subjects, update |     329 |    322 |       322 |    −3.6% |    −0.3% |       −1.1% |       −3.0% |
| Radarr push                        |     104 |    109 |       109 |    +0.5% |    −8.8% |       −7.3% |       +4.2% |
| review-created                     |      90 |     94 |        94 |    −6.2% |    +5.1% |       −3.9% |       +3.7% |
| Sonarr push                        |     104 |    109 |       109 |    −3.2% |    +1.0% |       +0.3% |       +3.1% |
| TMDB movie trending                |     182 |    111 |       111 |    −5.4% |   −12.3% |      −14.4% |       −9.9% |
| TMDB show trending                 |     209 |    111 |       111 |    −9.0% |   −16.7% |      −21.2% |      −11.3% |
| fitness `workout-editor-save`      |     197 |    182 |       182 |   −12.1% |    −8.0% |      −12.2% |       +1.0% |

- **Every case is within 5% of base, cold and warm.** The worst is Radarr push warm at +4.2%; its
  guest `executionMs` medians are equal (46 ms).
- **Every per-operation provider module is at or below its base size** except TMDB `assets` (+3 KB),
  whose time matches base.

### Archive sizes

| Plugin  | Build        | Modules | Compiled JavaScript | `providers/` modules |       Zip |
| ------- | ------------ | ------: | ------------------: | -------------------: | --------: |
| Media   | Base         |     224 |          30,091,025 |           11,256,247 | 7,996,105 |
| Media   | `8d91c621f2` |     135 |          21,271,348 |            3,809,084 | 5,710,328 |
| Media   | Per-op       |     224 |          25,145,545 |            7,699,326 | 6,867,939 |
| Fitness | Base         |      36 |           4,335,656 |              343,225 | 1,441,922 |
| Fitness | `8d91c621f2` |      30 |           3,737,102 |              132,826 | 1,314,794 |
| Fitness | Per-op       |      36 |           3,975,483 |              371,207 | 1,382,270 |

Per-operation modules repeat each provider's vendor helpers, so the media archive's compiled
JavaScript grows 18% over `8d91c621f2` but stays 16% under base and under the 32 MiB archive limit.
