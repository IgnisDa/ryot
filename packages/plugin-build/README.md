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
   authored manifest, rejecting entries the build derives and more than
   `PLUGIN_DEPENDENCY_LIMITS.count` dependencies, and derives operations (with their JSON
   Schema documents), `script` queries named by their slug, providers, hooks, workflows, import
   sources, integration providers and folds from the definition fragments. A definition must
   declare the slug its script was compiled with. A derived query whose name an authored query
   already uses fails with `query-name-conflict`, and one whose row JSON schemas the contract's
   `PluginScriptQueryResult` rejects, because they do not convert back to a schema, fails with
   `invalid-query-result`.
5. **Checks.** Manifest display text must name English keys with exactly the declared arguments,
   and client export entries must live under `client/entries/`.
6. **Client.** When the manifest declares `client`, the `PluginDependencySources` port resolves
   each dependency package its `dependencies` name, once per package and in declaration order, to
   its client exports and source tree. The build compiles each package's English catalog from its
   `shared/messages/` and counts the bytes the client compiler stages for it: its `client/` and
   `shared/` TypeScript sources and the message builder generated from that catalog. Every alias of
   a package that is unavailable, whose catalog is invalid or that stages more than
   `PLUGIN_DEPENDENCY_LIMITS.sourceBytes` gets a `validate`-phase `dependency-unavailable`,
   `dependency-catalog-invalid` or `dependency-too-large` diagnostic. Resolution stops with
   `dependency-too-large` at the package that takes the total past
   `PLUGIN_DEPENDENCY_LIMITS.totalSourceBytes`, before the port loads another. The
   `PluginClientCompiler` port then compiles `client/` and `shared/` into the client artifact, with
   each alias's staged sources, exports and catalog as `dependencySources`, so dependency imports
   type-check against the dependency's source.
7. **Manifest.** Decodes the full manifest, recording `ryotRelease`, and rejects duplicate script
   slugs.

The result holds the manifest, compiled scripts, compiled client and catalogs, which are the inputs
of `writePluginArchive`, plus the warnings of a successful build. Validating definitions against
dependencies stays with the caller, which knows where they come from: the CLI resolves them from
`node_modules`.

## Ports and diagnostics

`src/ports.ts` declares the Effect services the caller provides. The CLI provides in-process
compilers, a declarer that imports authored modules with Bun, and dependency sources from the
installed packages in `node_modules`; the server provides supervised compiler workers, a sandboxed
declarer, and dependency sources from the active plugins the build's owner can depend on. A declarer must not bind host APIs: `declarationFragment`
needs none. Every failure of the source is a `PluginBuildFailure` carrying `PluginDiagnostic` values
from `@ryot-io/contract` (phase, code, severity, message and an optional file, line and column),
bounded with `limitPluginDiagnostics`. A port whose host cannot run a step, such as a compiler worker
or sandbox that is down, fails with `PluginBuildUnavailable` instead, since the same source may build
when retried. `src/diagnostics.ts` converts catalog
and compiler diagnostics to that shape.
