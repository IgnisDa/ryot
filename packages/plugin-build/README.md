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
   manifest module with its runtime imports.
4. **Declaration.** `declareCompiledPlugin` (`src/compiled-declarations.ts`) passes the compiled
   manifest module and the first compiled module for each script entry to the `PluginDeclarer`
   port. The port runs the module and returns the JSON from `declarationFragment` in
   `@ryot-io/plugin-backend-sdk/declaration`. The fragments share the archive manifest's size budget
   (`PLUGIN_ARCHIVE_LIMITS.maxManifestBytes`), checked as each arrives.
   `assembleDeclaredManifest` (`src/declarations.ts`) decodes the strict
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
6. **Client.** For a plugin that declares `client`, the build resolves each dependency package
   once in declaration order. It prepares the package's non-test `client/` and `shared/` TypeScript
   sources and generates its message builder from its English catalog. The compiler receives
   these text files and export entries once per scoped package in `dependencySources`, plus
   the alias map in `pluginDependencies`. It validates package keys, paths and byte limits
   before using the sources for type checking. The linter uses the same prepared text and aliases.
   Each alias of an unavailable dependency or one with invalid messages, invalid UTF-8 or more than
   `PLUGIN_DEPENDENCY_LIMITS.sourceBytes` bytes gets a `validate` diagnostic. Resolution stops at the
   package that takes the total past `PLUGIN_DEPENDENCY_LIMITS.totalSourceBytes`.
7. **Lint.** `lintPluginSources` (`src/lint.ts`) checks the `.ts` and `.tsx` sources in
   `backend/`, `client/`, `manifest/` and `shared/`. It first rejects comments that suppress a check
   (`eslint-disable`, `oxlint-disable`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`). It tests every line of every
   comment outside string literals, trimmed, with TypeScript's directive pattern, so a directive on
   any line of a block comment counts. It then runs the `PluginSourceLinter` port with the generated
   message builder and the dependencies staged in the client step. Each finding becomes a
   `lint`-phase error coded with its rule, such as `react-hooks/exhaustive-deps`, sorted by file,
   position, code and message.
8. **Manifest.** Decodes the full manifest, recording `ryotRelease`, and rejects duplicate script
   slugs.

The result holds the manifest, compiled scripts, compiled client and catalogs, which are the inputs
of `writePluginArchive`, plus the warnings of a successful build. Validating definitions against
dependencies stays with the caller, which knows where they come from: the CLI resolves them from
`node_modules`.

## Ports and diagnostics

`src/ports.ts` declares the Effect services the caller provides. The CLI provides in-process
compilers and evaluates the emitted modules with Bun, linking their runtime imports against the
installed CLI. It uses a single source snapshot for each dependency it resolves from `node_modules`.
The server provides supervised compiler workers, a sandboxed declarer, and dependency sources
from the active plugins the build's owner can depend on. Both
provide `bunPluginSourceLinter()` from `src/lint.ts` as the `PluginSourceLinter`. Its Layer runs
at most `PLUGIN_LINT_LIMITS.concurrency` (2) lints at a time. Each stages the sources in a scoped
temporary directory with the message builder, the client compiler's TypeScript options
(`PLUGIN_CLIENT_TYPESCRIPT_COMPILER_OPTIONS`) and ambient declarations
(`PLUGIN_CLIENT_AMBIENT_DECLARATIONS`) from `@ryot-io/plugin-client-contract`, `node_modules` links
to the packages the compilers let plugin sources import (the plugin entries of
`PLUGIN_CLIENT_DEPENDENCY_REGISTRY` and the backend SDK and Plugin Kit imports), and each
dependency's staged sources with TypeScript `paths` for its exports.
The linter copies `plugin-lint.toml` to the temporary directory as `bunfig.toml` and runs
`bun lint` with the current Bun executable, two threads, JSON output and inline configuration
disabled. Only `PATH` passes through to the subprocess. The configured TypeScript rules enable
type-aware linting and reject floating promises even under `void`. The generated message builder
provides types but is excluded from linting. A lint that exceeds the client compiler's time limit
fails with `lint-timeout`. On Linux, a process tree that exceeds its memory limit fails with
`lint-memory`. A linter that cannot be found or
spawned, or whose output is not its JSON report, fails with `PluginBuildUnavailable`, whose message
carries its output and standard error. A declarer must not bind host APIs: `declarationFragment`
needs none. Every failure of the source is a `PluginBuildFailure` carrying `PluginDiagnostic` values
from `@ryot-io/contract` (phase, code, severity, message and an optional file, line and column),
bounded with `limitPluginDiagnostics`. A port whose host cannot run a step, such as a compiler worker
or sandbox that is down, fails with `PluginBuildUnavailable` instead, since the same source may build
when retried. `src/diagnostics.ts` converts catalog
and compiler diagnostics to that shape.
