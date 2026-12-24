# E2E

API and browser integration tests run with Bun's native test runner and file isolation.

## Commands

Do not run the entire e2e suite together. For final acceptance, run files separately so failures remain isolated:

```bash
bun turbo --filter=@ryot-io/e2e test:e2e -- '<file1>' '<file2>'
```

The test cache key includes workspace dependencies through Turbo transit tasks, which track source
changes without running dependency scripts. Do not use `--only`: it removes those dependencies
from the cache key. The harness builds required artifacts without forwarding test filenames,
so builds reuse their normal cache keys.

The runner discovers files within the selected suite. Use these commands from the repository root.
A file argument restricts the command to that file. Without file arguments, it runs all files in the
selected suite.

| Command                              | Test directories         | Execution                                                        |
| ------------------------------------ | ------------------------ | ---------------------------------------------------------------- |
| `bun run --cwd e2e test:e2e`         | `src/api`, `src/browser` | Standard API and browser shards                                  |
| `bun run --cwd e2e test:operational` | `src/operational`        | A fresh harness per capacity or recovery test                    |
| `bun run --cwd e2e test:live`        | `src/live`               | Real provider requests, no API credentials                       |
| `bun run --cwd e2e test:perf`        | `src/perf`               | Independent benchmarks with reads and writes sharing one library |

For example, to run just the concurrent imports test, use
`bun run --cwd e2e test:operational src/operational/media/concurrent-imports.test.ts`.

The capacity gate exercises production-size durable execution with a 15-minute budget. The overlap
gate submits overlapping 5/20-import waves and requires completion without PostgreSQL deadlocks.
The checkpoint recovery gate imports 3,201 measurements and kills the API after a saved application
checkpoint. It verifies unique records after restart and records checkpoint and journal sizes.
The sync gate collects 101 provider windows twice and verifies that unchanged progress retains its
event identities. It uses the runner's shared target. The other three gates start their own
PostgreSQL, object storage and API after the runner prepares the artifacts and verifies the sandbox.
Run these gates separately to keep their timing and memory samples interpretable.
The live suite covers Open Library, Apple Podcasts, AniList, Free Exercise DB and PokéAPI.

## CI

CI runs e2e on the checkout inside the CI toolchain image through `infrastructure/images/run.sh` (see
[`infrastructure/images`](../infrastructure/images/README.md)), as UID/GID 1001 with the host Docker socket for the PostgreSQL
and object-storage containers. It runs whenever Turbo reports this workspace affected, as eight
parallel jobs that each run `test:e2e` with `RYOT_TEST_SHARD`, so each job owns its backend
and an eighth of every file group. Each job first runs `build:artifacts` on the host network, which
restores the harness's builds from the Turbo remote cache into the checkout. The test run then
gets its own network namespace and reaches the test containers through the host gateway: on the
host network, Chromium sees every interface a container start or stop adds or removes and aborts its
in-flight requests with `ERR_NETWORK_CHANGED`. Without the remote cache there, the harness's build
reuses the checkout's local cache. Each job points the
container's temp directory at a runner directory and sets `E2E_TRACE_DIRECTORY`, so every browser
context records a Playwright trace that is kept only when its test fails. A failed job uploads the
server and PostgreSQL logs and those traces as `e2e-output-<shard>`; open a trace with
`bunx playwright show-trace <file>`. `test:e2e` declares `RYOT_VERSION`, so the harness builds
artifacts under the same Turbo cache keys as the candidate image, and passes `TMPDIR` and
`E2E_TRACE_DIRECTORY` through.

The same validation plan starts four parallel [operational jobs](../.github/workflows/operational.yml).
Each job runs one file on a separate runner. They feed the required validation result.
The full-size import test logs peak advisory lock contention, checks for
waiting locks after both imports complete and requires zero deadlocks.

[Live providers](../.github/workflows/live-providers.yml) run daily at 01:17 UTC and
[benchmarks](../.github/workflows/performance.yml) at 02:37 UTC. All three workflows support
manual dispatch on a selected branch. Live and performance failures are independent of publication
and PR validation.

Benchmarks run in four jobs for provider latency, imports, flows and the library. Each uploads
raw measurements for 30 days. The report compares milliseconds by label with the most recent
successful scheduled run on the default branch. It flags increases of at least 20% and 10 ms for
investigation. Timing changes alone never fail the job. Failed reads and missing write targets
fail the benchmark report so an incomplete run cannot become the baseline. The comparison JSON
is kept for 90 days. With no retained baseline, the workflow still reports current measurements.

## Harness

`global-setup.ts` builds required artifacts, provisions PostgreSQL and object storage, then starts one shared backend serving the SPA and `/api` from one origin. It publishes that backend through `E2E_API_URL`, `E2E_FRONTEND_URL`, and `E2E_ADMIN_ACCESS_TOKEN`, which worker processes inherit. Setup also starts a fake Pro key verifier that lives until teardown. The shared server and every API process inheriting the worker environment run with a valid Pro key; suites that assert non-Pro behavior set `SERVER_PRO_KEY: ""` in their server's `extraEnv`. The shared server uses an isolated log directory; `E2E_SERVER_LOG_FILE` lets scoped fixtures add retained log files without changing the active log.
Each isolated test file decodes this configuration into a shared target. Isolated servers return their own target and never change the worker environment. Pass that target to session constructors and target-only setup helpers. Sessions bind their HTTP calls, companion upload/download/WebSocket URLs, and `adminCall` authority to the same target; installed plugin fixtures retain it for updates and strict cleanup. API and frontend URLs remain separate for OAuth and replica cases. Cross-server backups explicitly download through the source session and upload through the destination session.
Each acquired container, storage client, and API process registers a Scope finalizer before later setup runs. Startup failure or interruption closes acquired resources; normal teardown stops API processes before their infrastructure. Testcontainers' Ryuk reaper removes containers if the test process exits unexpectedly. Server and PostgreSQL logs are retained after teardown.
On macOS, setup holds a `caffeinate` idle-sleep assertion until teardown or runner exit so wall-clock deadlines and OAuth tokens remain valid during the run.

The PostgreSQL container enables lock-wait and failed-statement logging with PID and transaction ID
prefixes. Setup prints the retained log path. A deadlock entry contains PostgreSQL's process graph and
the conflicting statements; inspect that file before the test teardown process exits.

Up to six files, and no more than half the machine's available parallelism, share the backend concurrently: browser files each drive a Chromium, and many API files start their own servers. Servers a file starts with `startApiProcess` are marked as the first out-of-memory victims on Linux, so memory pressure costs that file instead of the shared backend. Tests and hooks time out after 180 seconds. Tests that write 101-set workouts raise their own timeout with `LARGE_WORKOUT_BUDGET` from the Fitness fixtures, which also bounds their event-write waits for sequential production policy workflows and record processing. The opt-in media gates raise their own timeout to their gate budget plus 30 seconds. `startIsolatedApiServer` and `startIsolatedHarness` start an API with its own infrastructure and optional `extraEnv` for suites that need different server configuration; `startApiProcess` owns spawning and the health wait for suites that share infrastructure across processes. Each spawned API writes a unique `SERVER_LOG_FILE` under the OS temp directory, captures its console output beside it as `.stdout` and `.stderr`, and prints those paths. Health checks fail as soon as the API process exits.

System plugins are instance-wide, so installing, updating, or removing one on the shared backend marks every open page stale and covers it with the update prompt. The test launcher runs browser files and `src/api/kernel/pages` before other API files. API files may change system plugins on the shared backend. A file that changes system plugins while pages in other files may be open, or whose own pages must survive such changes, calls `runFileOnIsolatedServer` at module level; the helper points the file's fixture defaults at its own server. The launcher sets `E2E_PAGES_OPEN` for that group, and the test-support system plugin fixtures then fail at once on the shared backend instead of covering another file's open pages with the update prompt.

Fixtures mirror ownership: generic platform fixtures live under `src/fixtures/kernel`, plugin-owned domain fixtures under `src/fixtures/plugins/<plugin>`, and cross-cutting harness code under `src/support`. There is no aggregate fixture barrel. Kernel suites that need plugin-owned schemas import that plugin fixture explicitly.

Effect-native fixtures return effects. `it.live` supplies per-test `Scope` and the shared E2E services (HTTP client, Playwright spawner, child process spawner, plugin compilers) without `TestClock`; do not use `it.effect` for real-time waits. Scoped network resources use `Effect.acquireRelease`; `startFakeHttpServerScoped` and `startFakeAppriseServerScoped` close their servers with the test Scope. Bun hooks run Effect setup with the harness `runPromise`, which provides the same services, and await `stop()` cleanup. Wrap unavoidable third-party Promise APIs at fixture boundaries with typed `Effect.tryPromise` errors.

E2E enforces the normal Effect async, HTTP, JSON, and platform rules. Keep local inline suppressions only where Playwright evaluates an async callback in the browser or an external API requires a Promise callback; state the boundary in the comment.

`src/browser/browser-extension` runs the real browser extension against the server. Extensions need a persistent profile and the full Chromium instead of its headless shell, so `src/support/browser-extension.ts` launches its own browser rather than using the shared Playwright spawner. The same file serves pages with a silent hour-long video, each site under its own `localhost` name.

Provider fixtures install offline scripts through the test-support plugin endpoint. Best-effort teardown stops on persistent references; tests that assert removal must delete references and use strict uninstall. Admin setup uses typed `testSupport` operations. Resolve plugin-owned definitions by plugin plus local slug because local slugs are not globally unique.

The SSE catalog and live-updates fixtures validate transport headers/frames and support OAuth or API keys. The live-updates fixture asks for population through the populate endpoint, buffers `entity-updated` frames for later waits, and closes its stream with the test scope; the protocol is described in [`kernel/client/src/modules/entity-watches/README.md`](../kernel/client/src/modules/entity-watches/README.md).

## Performance probes

The runner prints a temporary directory for each invocation's reports. Individual output paths
can be overridden with `PROVIDER_PERF_OUT`, `IMPORT_PERF_OUT`, `FLOW_PROBE_OUT`,
`LIBRARY_CHECK_OUT` and `WARM_WRITES_OUT`. The flow probe produces a JSON array. The other
probes append newline-delimited JSON. Use fresh output paths for each comparison.

The local harness enables PostgreSQL statement statistics for flow and library benchmarks.
The [library fixture](src/perf/library.ts) creates one user with short and long show histories,
completed movies, reviews, repeated music plays and workouts with different set counts. It seeds
once before the selected library tests. Reads finish before writes begin. To run just those tests:

```bash
bun run --cwd e2e test:perf src/perf/library-check.test.ts src/perf/warm-writes.test.ts
```

### Library measurements

`src/perf/library-check.test.ts` times the reads behind the Media and
Fitness pages, entity detail and the plugin catalog for the user with the largest library and the
user with the most workouts. `src/perf/warm-writes.test.ts` times review
deletes, progress logs, episode logs (including the largest show) and workout saves against the
longest and shortest histories of the user with the most events, undoing each write after its
sample. Both find their users and targets with discovery queries, run `3` warmup and `10` (reads) or
`20` (writes) samples after the database goes quiet, and append one aggregate JSON line per read or
scenario to `LIBRARY_CHECK_OUT` or `WARM_WRITES_OUT`: sample count, p50/p95 round-trip milliseconds,
statements per request and their execution time, response bytes, and for reads the slowest
statements' per-request time, length and parameter count. Failures report only their tag. Other
knobs are `*_WARMUP`, `*_SAMPLES`, `LIBRARY_CHECK_ONLY` (read labels), `WARM_WRITES_ONLY` (scenario
prefixes), `LIBRARY_CHECK_PAGE_LOADS` and `LIBRARY_CHECK_TODAY`. `WARM_WRITES_USER_RANKS` (default
`0`) lists users by their rank in event count; several ranks run concurrently without waiting for a
quiet database, so their statement counts include each other's writes, and each line carries its
`rank`. `LIBRARY_CHECK_WRITES=1` adds lifecycle writes that leave fixture titles behind, so never set
it against real data.

They run against a server the harness did not start when `E2E_TARGET_URL` names its origin and
`E2E_TARGET_CREDENTIALS` a JSON file `{ "adminAccessToken": "...", "databaseUrl": "..." }`; the test
launcher then skips setup and seeding and accepts only the two library files. The probes impersonate
users through the admin token and only read through `databaseUrl`, so give that role
`pg_read_all_stats` and `pg_read_all_data` and nothing more; the server's database needs
`pg_stat_statements`. Turbo does not pass these variables, so run the package script from `e2e`:

```bash
E2E_TARGET_URL=http://127.0.0.1:18000 E2E_TARGET_CREDENTIALS=/path/to/credentials.json \
  LIBRARY_CHECK_OUT=/tmp/reads.ndjson \
  bun run test:perf --timeout=3600000 'src/perf/library-check.test.ts'
```

To measure a V1 backup, keep the data and the server on a Docker network created with `--internal`:

1. Start `postgres:18-alpine` on that network with `shared_preload_libraries=pg_stat_statements`,
   restore the dump with `pg_restore`, then create the extension and the read-only probe role.
2. Build the image from the checkout and start it on the same network with `--cpus=2 --memory=4g`,
   `DATABASE_URL`, `SERVER_ADMIN_ACCESS_TOKEN`, `SCHEDULER_DISABLE_DISPATCHERS=true` and
   `SERVER_DISABLE_NOTIFICATIONS=true`. Its first start runs the
   [V1 to V2 migration](../apps/server/src/migrations/README.md). Set `PORT` and `FRONTEND_URL` to the
   same loopback origin the probes use (for example `PORT=18000`,
   `FRONTEND_URL=http://127.0.0.1:18000`): the server fetches its own OAuth keys from that origin.
   Analytics reads need Pro; without a Pro key the probes report them by their failure tag.
3. Check egress from a container on the network, for example
   `bun -e 'await fetch("https://example.com", { signal: AbortSignal.timeout(5000) })'`, which must fail.
4. Publish the server and database to the host through a forwarding container attached to the
   internal network and to an ordinary bridge network (for example `socat`, or Bun's `node:net`
   piping), so the server itself never joins a network with a route out.
5. For traces, add `OTEL_EXPORTER_OTLP_ENDPOINT` pointing at a collector on the internal network; a
   `Bun.serve` that appends each `/v1/traces` body to a file is enough. Server time per request is the
   root HTTP span's duration.

`src/perf/imports.test.ts` runs on the e2e harness, never against real
data: it creates users and imports generated records. It times a Fitness OpenScale CSV import (a
plugin source) and two `data-json` documents, one of events on one entity and one of entities each
with a relationship and an event, from run creation to completion. It appends one line per import
to `IMPORT_PERF_OUT` with record count, p50 and max milliseconds and records per second.
`IMPORT_PERF_ROWS` (default `3201`) sets the size and `IMPORT_PERF_SAMPLES` (default `3`) the
samples, each with a fresh user.

Compare reports by label. Round-trip time includes the forwarder; statements per request count every
application statement that ran during the request, so background work shows up as noise in the max.

## Assertions

`pluginNamespacePackages` creates independent Whiskey packages A/B with identical metadata and
local declarations. A2 preserves A's package identity and adds an optional field; Claim deliberately
uses A's identity with different executable content. Each case gets fresh package identities and
external IDs. Select installations, definitions, operations and routes by exact owner, never by
the shared `whiskey` slug. Provider graphs use offline compiled scripts; suspended-writer cases
use a scoped fake upstream. The fixture is available through `~/fixtures/kernel`.

Assert the transport tag or category, module-owned kebab-case reason code, and structured parameters. Never assert server English, localized copy, or diagnostic prose. Raw compiler/runtime diagnostics may be asserted only on plugin-author, admin, or test surfaces that explicitly expose them.

## Pseudo-locale

`src/browser/pseudo-locale.test.ts` sets a user's `interfaceLocale` to the `en-XA` pseudo-locale,
whose kernel and plugin catalogs are generated by the catalog builds, and walks key kernel settings
and plugin home screens, scanning each once the authenticated shell has painted: the
session-restoring fallback can show the bundled English catalog while the locale's catalog loads. It
fails on any visible text node or `aria-label`, `title`, `placeholder` or `alt` attribute of a
visible element, in the shell or a plugin frame, that has Latin letters but no pseudo-locale
accents. Its explicit allowlist covers brand names, package IDs, workspace identity titles (package
and plugin ID), shortcut key caps and the test user's data; month, weekday and language names that
`Intl` formats from locale data also pass. Add screens to its lists as they convert.

## Capacity

The shared harness uses at most six workers (no more than half the available parallelism), a 3,264 MiB sandbox memory budget, which plans five sandbox slots (the derived default plans two), an API database pool of 100, and PostgreSQL `max_connections=400`. Keep production Effect Cluster expiry behavior so recovery regressions remain visible. Do not raise worker, sandbox, or pool settings without fresh load evidence.

Watch app-pool waits, cross-suite timeouts, connection ceilings, lock waits,
stalled progress, and overlapping sandbox work.
