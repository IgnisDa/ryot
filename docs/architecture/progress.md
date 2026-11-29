# Architecture governance progress

This worktree started from `220c0295b4` on `ultra-rewrite`. The initial scan indexed 36 Bun
workspaces, TypeScript and JavaScript source, native and deployment entry points, and 1,449 tracked
TypeScript and Node test files. The write-pipeline consolidation, website billing consolidation,
and legacy crate removal inform the current boundaries.

- **Inventory.** The architecture map and dependency graph record current owners and feature edges.
  The source scan identified 14 exact duplicate clusters at baseline and 11 after the migrations. It
  also flagged similar names for caller and semantics review.
- **Definition snapshots (`3b5cc11d76`).** The repository uses the definition model's conversion. The backend suite
  passed 2,992 tests, including repository and ingestion coverage.
- **CSV import parsing (`eaa9f15fd0`).** Media and Fitness use the bundled SDK helper. The compiler's 114 tests
  include the unchanged Papa Parse runtime import. The SDK passed 87 tests covering this and other
  capabilities. Media passed 2,169 tests and Fitness passed 179 tests.
- **Client ingestion (`dbb2401dcc`).** Integration readiness gets its query and evaluation from Integrations.
  The static scan confirmed removal of the reverse edge from Imports. The client passed 649 tests
  and the import-boundary fixture passed.
- **Egress (`8a4f25f17d`).** Configuration and egress meet in the platform HTTP composition layer. The static
  scan confirmed removal of the reverse edge from egress to config. A regression test exercises
  the allowlist through the live layer and passed in the backend suite.
- **Source validation.** CI runs the shared tooling checks and kernel client check ahead of the
  image candidate. The local tooling suite passed 64 tests, including the import restrictions,
  test-double rule, and preview-source fixtures. Hosted execution is pending.
- **Metron (`c719f1bcfe`).** The comic and person providers use the same UTC-year conversion. The existing comic
  search test now covers a UTC year boundary and passed in the Media suite.

## Verification environment

Bun 1.4.4 and Node 24 run the local checks. The first root check exposed a dependency on the browser
extension's generated WXT types. Generating them before the root check completed the local setup.
The root check completed 51 Turbo tasks across 36 workspaces and checked the 32 projects in the
root TypeScript solution.

The first filtered package run reached the backend suite and stopped during PostgreSQL setup.
Passing Colima's non-default socket to Testcontainers allowed the backend suite to run.

The four affected browser and API end-to-end files passed 21 cases. Coverage included import setup
and reporting, integration setup, and Media and Fitness import behavior.

## Review and cleanup

An AST comparison matched each replaced function body to its canonical implementation. A second
source scan verified the removed feature edges and found no undeclared workspace imports.
Checked workflow structure, local documentation links, and diff whitespace. Cleanup removed
temporary audit files. Independent reviewer sign-off and hosted CI are pending.

## Follow-up pass

The deployment decision keeps one active backend process per database.

- Restored four missing workspace project references and added a coverage check. The client build
  reproduced the missing WXT config error before the change and passed without WXT output with
  its explicit TypeScript config.
- Declared the docs-to-server tooling dependency. Both production and docs Turbo prune checks
  passed with the expected shipped-plugin inputs. The earlier relative import and the tooling export
  produced byte-identical generated configuration references.
- Shared hosted OAuth status components and plugin catalog invalidation transactions.
- Moved plugin bootstrap commit wiring to changes. Moved page provider and host composition to
  the authenticated route and added a shell import boundary fixture.

The root check passed across all 36 TypeScript projects, and the workspace guard rejected the old
32-project inventory. The client suite passed 649 tests, the backend suite passed 2,992, and the
server suite passed six. Four targeted end-to-end cases passed across hosted two-factor, plugin
preferences, plugin scroll and focus, and account bootstrap identity.
The remaining dependency components still span 23 backend and 20 client features.
Cleanup removed the docs TypeScript root directory override that let the relative import reach
server source. The import fixture, current dependency scan, and generated-output comparison
verified the narrowed boundaries. Hosted CI and independent reviewer sign-off remain pending.
