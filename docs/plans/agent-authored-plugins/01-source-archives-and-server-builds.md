# Phase 1: Source Archives and Server Builds

Read [00-overview.md](00-overview.md) first.

## Goal

The server builds every plugin from its source tree. Archives carry source. `ryot plugin push`
replaces uploading a locally compiled archive.

## Archive format

- An archive contains `plugin.json` (`{ryotRelease}`) and the authoring source tree under
  `source/`: `manifest/` (entry `manifest/plugin.ts`), `shared/` (catalogs in
  `shared/messages/<locale>.json`), `backend/` and `client/`, under the canonical relative path rules
  already enforced for archives.
- Compiled artifacts (manifest, backend scripts, client module artifact, compiled catalogs) are an
  optional `cache/` section recording the source hash it was built from. Only shipped system plugins
  use it; private uploads ignore it.
- `@ryot-io/plugin-archive` owns reading and writing both sections deterministically and their
  limits. The existing `PLUGIN_ARCHIVE_LIMITS` grow a source budget.
- The manifest's recorded `ryotRelease` remains the only compatibility marker. An archive recorded
  by a newer release than the server fails with `ryot-upgrade-required` before building.

## Revision identity

- A revision's content hash keeps its existing inputs and adds the source hash. Builds are
  deterministic, so equal source yields equal compiled output on the same release.
- Source is stored deduplicated by source hash (`plugin_source`, `plugin_source_file`); each revision
  references it, and `plugin.built_release` records the release that built the active revision.
  Backups carry the source.

## Server build pipeline

Ingestion becomes: read archive → validate source structure → reuse or build → validate (existing
ingestion validation) → store revision.

1. **Reuse.** System plugins ship with a prebuilt cache from server assembly, valid for the release
   that recorded it, so boot does not compile them. Private plugins always build from source.
2. **Compile.** Run the backend compiler in a new plugin-package compiler worker pool and the client
   compiler in the existing pool, with the plugin's compiled source-locale catalog.
3. **Declare (sandboxed, D4).** Replace `declareDefinitions`/`loadManifest`'s native `import()` with
   sandbox declaration runs, one per module: the compiled manifest module and each compiled
   definition entry run in the plugin sandbox as the owner, with no host API and a fixed clock, which serializes the authored manifest and the declarations derived from definition
   modules (operations, hooks, providers, import sources, integration providers, workflows, folds)
   to JSON for the host to decode. Nothing authored executes in the server or compiler-worker
   process.
4. **Resolve dependencies** from the owner's installed plugin revisions, as ingestion validation
   already does; nothing new is needed on the server.
5. **Diagnostics.** Compiler, catalog, declaration and validation failures return as one bounded,
   structured diagnostic list (file, line, code, message) usable by both the CLI and agents.

The derivation logic in [`packages/cli/src/declare.ts`](../../../packages/cli/src/declare.ts) and
[`build.ts`](../../../packages/cli/src/build.ts) moves to a package both the server and the CLI
use: `@ryot-io/plugin-build`. The CLI supplies in-process compilers and a local declarer; the
server supplies compiler workers and the sandbox.

## Rebuilds

A keyed rebuild job, modelled on `page-artifact-rebuild`, rebuilds active private plugins built by another release from their stored source, as a new
revision fenced on the content hash. A failed rebuild keeps the previous revision running, is not
retried for that release, and marks the plugin as needing an update.

## CLI

- `ryot plugin push` packs the source tree, uploads it to the user's server with an API key, and
  prints the server's diagnostics. A successful push creates or updates the private plugin with that
  package ID and activates it directly; phase 2 adds approval.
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
- A server on a new release rebuilds stale private plugins in the background and keeps serving the
  old revision until each rebuild succeeds.

## Out of scope

Authority approvals (phase 2), workspaces and agent tools (phase 3).
