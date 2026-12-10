# Phase 1: Source Archives and Server Builds

Read [00-overview.md](00-overview.md) first.

## Goal

The server builds every plugin from its source tree. Archives carry source. `ryot plugin push`
replaces uploading a locally compiled archive.

## Archive format

- An archive contains the authoring source tree: the package manifest module, `manifest/`,
  `shared/`, `backend/`, `client/` and `messages/`, under the canonical relative path rules already
  enforced for archives.
- Compiled artifacts (backend scripts, client module artifact, compiled catalogs) are an optional
  cache section, keyed by the compiler, artifact format, bridge and runtime versions that produced
  them.
- `@ryot-io/plugin-archive` owns reading and writing both sections deterministically and their
  limits. The existing `PLUGIN_ARCHIVE_LIMITS` grow a source budget.
- The manifest's recorded `ryotRelease` remains the only compatibility marker. An archive recorded
  by a newer release than the server fails with `ryot-upgrade-required` before building.

## Revision identity

- A revision's content hash covers the canonical source tree and the recorded manifest. Builds are
  deterministic, so equal source yields equal compiled output on the same server versions.
- Compiled output is stored as server artifacts keyed by `(content hash, compiler versions)`, the
  same pattern page artifacts use, so a server upgrade can rebuild without changing revision
  identity.

## Server build pipeline

Ingestion becomes: read archive → validate source structure → reuse or build → validate (existing
ingestion validation) → store revision.

1. **Reuse.** If the archive's compiled cache matches the server's versions and re-hashes to what it
   claims, use it. System plugins ship with a prebuilt cache from server assembly, so boot does not
   compile them.
2. **Compile.** Otherwise run the backend and client compilers over the source tree in the existing
   supervised compiler workers, with the plugin's compiled source-locale catalog.
3. **Declare (sandboxed, D4).** Replace `declareDefinitions`/`loadManifest`'s native `import()` with a
   sandbox invocation: the compiled manifest module and compiled definition entries run in the plugin
   sandbox, which serializes the authored manifest and the declarations derived from definition
   modules (operations, hooks, providers, import sources, integration providers, workflows, folds)
   to JSON for the host to decode. Nothing authored executes in the server or compiler-worker
   process.
4. **Resolve dependencies** from the owner's installed plugin revisions (their stored source and
   declarations), not from `node_modules` or `package.json`. `package.json` dependencies stop
   mattering to the build.
5. **Diagnostics.** Compiler, catalog, declaration and validation failures return as one bounded,
   structured diagnostic list (file, line, code, message) usable by both the CLI and agents.

The derivation logic in [`packages/cli/src/declare.ts`](../../../packages/cli/src/declare.ts) and
[`build.ts`](../../../packages/cli/src/build.ts) moves to a package both the server and the CLI
use. The CLI's local build reuses it only as an optional check.

## Rebuilds

A keyed rebuild job, modelled on `page-artifact-rebuild`, recompiles revisions whose stored
artifacts were built for other compiler, artifact format, bridge or runtime versions. A failed rebuild
keeps the previous artifacts running and marks the installation as needing an update from its owner.

## CLI

- `ryot plugin push` packs the source tree, uploads it to the user's server (API key or OAuth), and
  prints the server's diagnostics. A successful push creates or updates a private plugin revision
  awaiting activation (phase 2).
- `ryot plugin build` writes a source archive (optionally including the compiled cache) for
  distribution and runs the shared pipeline locally as a check when the SDKs are installed.

## Touched areas

- `packages/plugin-archive`, `packages/cli`, `packages/plugin-backend-compiler`,
  `packages/plugin-client-compiler`
- `kernel/backend/src/modules/plugins/packages` (ingestion pipeline, validation worker, system
  package sync), `modules/scripts/registry`
- `kernel/sandbox` (declaration invocation)
- `apps/server` assembly (prebuilt caches for system plugins)
- Plugin authoring docs in `apps/docs/src/content/docs/plugins`

## Acceptance

- Media, fitness and fixture plugins install from source archives with prebuilt caches and from
  source alone, producing identical revisions.
- A source-only archive that imports an unregistered module, executes code at manifest top level that
  touches host APIs, or exceeds limits fails with structured diagnostics and no host-side execution.
- `ryot plugin push` against a dev server installs a plugin without a local compile.
- A server with bumped artifact versions rebuilds stale revisions in the background and keeps
  serving the old artifacts until each rebuild succeeds.

## Out of scope

Authority approvals (phase 2), workspaces and agent tools (phase 3).
