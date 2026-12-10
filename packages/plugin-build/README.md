# Plugin Build

`@ryot-io/plugin-build` builds a plugin from its source tree, held in memory as canonical paths to
bytes (`PluginSourceTree` from `@ryot-io/plugin-archive/source`). Compiling and running authored
modules are ports, so every host that builds plugins runs the same pipeline and a tree builds to the
same manifest, scripts and catalogs wherever it builds.

## Pipeline

`buildPluginSource({ tree, ryotRelease })` in `src/build.ts` stops at the first failing step:

1. **Source.** Checks every path against the source tree policy and limits of
   `@ryot-io/plugin-archive/source`, and requires `manifest/plugin.ts`, the fixed manifest entry.
2. **Messages.** `compilePluginCatalogs` (`src/catalogs.ts`) validates `shared/messages/<locale>.json`
   with the shared catalog validator, fails on unknown and unused keys across the tree's
   non-test sources and on kernel common message keys, generates the typed `catalogMessage` builder
   module, and adds the `en-XA` pseudo-locale.
3. **Backend.** The `PluginBackendCompiler` port compiles `backend/` and `shared/` into the
   manifest's `scripts` and their compiled modules, and `manifest/` and `shared/` into the compiled
   manifest module with its runtime imports, which a sandboxed declarer runs.
4. **Declaration.** The `PluginDeclarer` port runs `manifest/plugin.ts` and each script entry, and
   returns what `declarationFragment` from `@ryot-io/plugin-backend-sdk/declaration` makes of its
   default export: plain JSON. The fragments together may hold at most the archive's manifest
   budget (`PLUGIN_ARCHIVE_LIMITS.maxManifestBytes`), checked as each arrives. `assembleDeclaredManifest` (`src/declarations.ts`) decodes the strict
   authored manifest, rejecting entries the build derives, and derives operations (with their JSON
   Schema documents), providers, hooks, workflows, import sources, integration providers and folds
   from the definition fragments. A definition must declare the slug its script was compiled with.
5. **Checks.** Manifest display text must name English keys with exactly the declared arguments,
   and client export entries must live under `client/entries/`.
6. **Client.** When the manifest declares `client`, the `PluginClientCompiler` port compiles
   `client/` and `shared/` into the client artifact.
7. **Manifest.** Decodes the full manifest, recording `ryotRelease`, and rejects duplicate script
   slugs.

The result holds the manifest, compiled scripts, compiled client and catalogs, which are the inputs
of `writePluginArchive`, plus the warnings of a successful build. Validating definitions against
dependencies stays with the caller, which knows where they come from: the CLI resolves them from
`node_modules`.

## Ports and diagnostics

`src/ports.ts` declares the Effect services the caller provides. The CLI provides in-process
compilers and a declarer that imports authored modules with Bun; the server provides supervised
compiler workers and a sandboxed declarer. A declarer must not bind host APIs: `declarationFragment`
needs none. Every failure of the source is a `PluginBuildFailure` carrying `PluginDiagnostic` values
from `@ryot-io/contract` (phase, code, severity, message and an optional file, line and column),
bounded with `limitPluginDiagnostics`. A port whose host cannot run a step, such as a compiler worker
or sandbox that is down, fails with `PluginBuildUnavailable` instead, since the same source may build
when retried. `src/diagnostics.ts` converts catalog
and compiler diagnostics to that shape.
