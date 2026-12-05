# Vite Compiler

`@ryot-app/vite-compiler` is private, concrete infrastructure shared by Ryot's compiler workers. It
owns scoped `source/`, `generated/`, and `output/` filesystem workspaces, sanitized worker
environments, protected programmatic Vite 8 invocation, normalized diagnostics, deterministic
in-memory collection of every emitted file, and Ryot's shared Sandbox ESM build profile.

`./platform` exports `compilerPlatformLayer` and `compilerEnvironmentLayer`, the Bun filesystem,
Vite build service, and TypeScript session both compilers' callers provide at their entrypoints.

Every build receives its target compiler's self-contained TypeScript project options. Vite and
Rolldown use the runtime-relevant transform options without discovering `tsconfig.json` files from
resolved package sources; normal Vite filesystem and package resolution remains enabled.

`acquireCompilerWorkspace` accepts complete `sources` and `generated` file sets. A trusted pure
`generated` callback can calculate file contents from the workspace paths, such as stylesheet source
roots. Acquisition exclusively creates a fresh root with owner-only access, registers cleanup before
preparation, validates both namespaces, and writes files exclusively before returning the handle.
Existing addressed directories, files, and symlinks are rejected
without changing them. Parent directories are trusted supervisor/compiler locations; private roots
do not isolate code running as the same OS user. The standard Effect `FileSystem` service supplies
filesystem access; the workspace is removed on acquisition failure or when its owning scope closes.
A caller can supply `parentPath` and `jobId` so its supervisor knows the job directory before worker
startup. `ViteBuildService.layer` provides the live Vite invocation and can
be replaced by a deterministic Layer in tests. Its `build` operation maps Vite's Promise rejection
to a typed `ViteCompilerError`, retaining the original cause for diagnostic normalization. The
Vite plugin transform hook itself follows Vite's Promise callback API. Public failures use
`ViteCompilerError` and its stable `reason` field. Pure path validation, environment sanitization,
and output collection return Effect `Result` values; they do not throw. Bun callers provide the
standard `BunFileSystem.layer` (or their existing Bun services Layer) to workspace Effects.

`buildSandboxEsm` emits exactly one unminified ES2022 ESM file with an inline source map containing
normalized source paths and mappings but no `sourcesContent`. It accepts
either staged source files and a relative entry or an external/absolute entry through a generated
re-export. Callers provide exact aliases, the output filename, and the approved external import set.
The facility disables CSS, module preload, and code splitting, preserves strict entry signatures,
normalizes source-map paths, and rejects Node, Bun, URL, npm, and jsr imports, unapproved externals,
CommonJS output, and browser-only Vite helpers. It infers its TypeScript transform configuration and
does not discover tsconfig files.

`buildSandboxEsmPackage` applies that same profile to many entries of one source tree. It stages the
tree once and builds each entry against the shared workspace at the caller's concurrency, so a
package with many entries pays for staging once instead of once per entry. An entry may supply
`contents` that its own build reads at its path in place of the staged file, so one path can be built
in several forms against the same workspace. It returns one module per requested entry, in request
order.

The package does not own plugin source, TypeScript analysis,
artifact limits, hashing, publication, worker supervision, or client and sandbox artifact contracts.
Those decisions remain with the target compiler and `@ryot-app/compiler-worker`. The package does not
load caller Vite, environment, public-directory, or PostCSS configuration and does not install or
execute dependencies from staged sources.
