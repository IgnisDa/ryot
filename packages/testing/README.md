# Testing Infrastructure

`@ryot-io/testing/postgres-container` owns the shared PostgreSQL test container. Its
`startPostgresContainerEffect` and `stopPostgresContainerEffect` operations wrap Testcontainers
and Node log-stream completion once, with typed `PostgresContainerError` failures. The existing
Promise-returning `startPostgresContainer` and `stopPostgresContainer` exports serve the E2E
fixture; `postgresTestSetup` provisions scoped infrastructure for the native Bun runner. An explicit
`TEST_DATABASE_URL` uses the supplied database without starting a container.

Servers that test harnesses start choose their port with `reserveTestPort` from
`@ryot-io/testing/ports`. A server binds its port long after choosing it, so each choice is recorded
in a lock file under the system temporary directory that parallel test workers check before using a
port.

## Test Runner

`bun run test` runs workspace host tests. Use filtered root-level Turbo runs for affected packages
and select explicit e2e files through the e2e package script. Do not invoke `bun test` at the
repository root: client packages need the shared environment dispatcher and integration suites need
parent-owned setup.

Tests that need the provisioned database or the sandbox sidecar are integration tests, named
`*.integration.test.ts`. `ryot-test` skips them; `ryot-test --integration` runs only them and sets
`RYOT_TEST_INTEGRATION`. Test support that provides the database or the live sidecar requires that
variable through `requireIntegrationTest` or `integrationTestLayer` from
`@ryot-io/testing/integration-test`, so a misnamed file fails with an instruction to rename it.
A package declares `test:integration` only when it has integration tests, and CI runs those scripts
in the CI toolchain image with the sandbox installed (see [`infrastructure/images`](../../infrastructure/images/README.md)). Database-backed packages use `ryot-database-test` from
`@ryot-io/kernel-backend`, which provisions PostgreSQL before running `ryot-test --integration`.

Package scripts run `ryot-test`, which launches `bun test --isolate` through `runTests`. Effect tests import `it` and `layer` from
`@voila.dev/effect-bun-test`; native assertions, suites, and hooks come from `bun:test`.
Callable narrowing assertions use `@ryot-io/testing/assert`. Plain tuple-based parameterized tests use native
`test.each`, while Effect parameterized tests use `it.effect.each`.

`runTests` owns the child runner in an Effect Scope. Database and e2e setup runs in the parent
process so isolated test files cannot stop shared infrastructure. Test failures propagate
after scoped teardown. Worker processes inherit the provisioned database URL. `testWorkers`
resolves the worker count the same way Bun does (the last `--parallel`, else the caller's default)
so setup can size shared infrastructure before the runner starts.

`RYOT_TEST_SHARD=<index>/<count>` passes Bun's `--shard` to every run, so CI jobs split each
package's node, DOM, integration, and e2e files without listing them. An empty shard passes.

The runner publishes the native timeout as `RYOT_TEST_TIMEOUT`. Effect tests pass `testTimeout`
from `@ryot-io/testing/test-timeout` as their explicit registration budget. The community runner
then interrupts their fibers and runs finalizers before Bun's backstop expires. Per-test budgets
take precedence; zero disables the suite timeout.

Packages run `ryot-test` (`src/run-package-tests.ts`) or call `runPackageTests({ env, args, workers })` from
`@ryot-io/testing/run-package-tests` after scoped infrastructure setup. Importing the module does no
file discovery or execution; the Effect forwards environment and worker settings to both phases. The runner runs `.test.ts` files without browser globals
and `.test.tsx` files with the shared jsdom preload. Each file gets a fresh global and React cleanup.
The preload gives Testing Library's async queries half the test budget, so a slow runner gets the
same headroom as the package's timeout and a failed query still prints its DOM before interruption.
DOM events come from that window, including their subclasses. Fetch, Request, Blob, MessagePort,
and global cancellation remain Bun-native. DOM listeners use their owning window's AbortController;
host I/O uses the global controller. Signals must not cross these API realms.
File filters and native Bun test flags can be passed through the package test script.

## Reproducing intermittent failures

Use repetition and a recorded order seed through the owning package script:

```sh
bun run --cwd kernel/backend test:integration src/modules/backups/streaming-memory.integration.test.ts --rerun-each 3 --seed 42
bun run --cwd e2e test:e2e src/api/kernel/backups/lifecycle.test.ts --rerun-each 3 --seed 42
```

These are diagnostic runs, separate from cached Turbo acceptance runs. Every repetition must pass;
retries must not turn a failed execution into a passing gate. A seed reproduces test order, not OS
scheduling. Each repeated case must acquire fresh mutable fixtures and close its resources. File
isolation does not reset external state such as database rows between repetitions.

`captureTestProcess` runs a workload in a fresh Bun process, captures diagnostics, and kills and
awaits the child on interruption. `reportProcessMemory` records current memory and lifetime peak
RSS in bytes at workload phase boundaries. Peak RSS includes startup and cannot be reset by a phase
marker. Resource workloads must run in fresh processes rather than reusing a process across samples.
On Linux the peak comes from `/proc/self/status`'s `VmHWM`, which belongs to the current executable's
address space. `getrusage` retains the pre-exec address space's peak and can charge the parent's
memory to a newly spawned workload. Other platforms use `process.resourceUsage().maxRSS`.
