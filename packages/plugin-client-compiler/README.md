# Client Plugin Compiler

`ryot plugin build` uses this package to validate client sources and emit a reusable client module
artifact into the plugin archive. Server assembly builds the shared iframe runtime and kernel renderer
modules with the same compiler. The running server imports these artifacts and composes page documents
without invoking a compiler. Server plugin builds compile on demand in a supervised subprocess.

`compileClientPluginModule` and `buildClientRuntime` require `FileSystem`, `ViteBuildService`, and
`TypeScriptSession`; callers provide `compilerPlatformLayer` from `@ryot-io/vite-compiler/platform` at their entrypoint, so every
compile in that scope shares one TypeScript server. `compilerEnvironmentLayer` also type
checks the SDKs and other resolved dependencies to verify the compiler environment.

Module input selects `kind: "plugin"` with a required canonical `packageId`, or `kind: "kernel"`
without an authored package identity. Plugin builds return `PluginClientArtifact`; kernel renderer
builds and `buildClientRuntime` return `ClientRuntimeArtifact`. Both module kinds share source,
import, AST, semantic, stylesheet and output validation. Plugin package inputs may also contain
unrelated backend and manifest files.
Plugin input also requires `clientDeclarationHash`, computed from the full canonical manifest client
declaration, and `catalog`, the plugin's compiled source-locale catalog. The compiler generates the
typed `catalogMessage` builder from it at the reserved path `shared/messages.generated.ts`, which no
input may supply; a catalog over the catalog limits fails with `RYOT_CLIENT_MESSAGES`. Module artifacts record the scoped package/export targets encountered during import
resolution, not every declared dependency alias. Kernel modules share this import metadata; the root
runtime has no plugin imports. Embedded composition metadata remains separate.

## Source And Import Policy

Validated package-relative `client/**` and `shared/**` files are staged under the workspace source
namespace. Compiler-owned module and style entries are staged separately. Normal Vite and
TypeScript bundler resolution handles relative TypeScript imports, including extensionless imports
and `.js` specifiers that resolve to TypeScript sources.

Author imports are checked before Vite runs, including type-only imports. The data-only dependency
registry, `PLUGIN_CLIENT_DEPENDENCY_REGISTRY` from `@ryot-io/plugin-client-contract`, is the
authority for trusted, neutral and kernel module membership and TypeScript entry resolution, and the
build lint links the packages it names. Type checks also read the contract's
`PLUGIN_CLIENT_AMBIENT_DECLARATIONS` for `import.meta.env` and asset imports. Kernel entries, `@ryot-io/kernel-messages/message` and the
`@ryot-io/ryotql-recipes` entrypoints kernel renderers read, are importable only by `kind: "kernel"`
renderer sources, so plugins cannot reference kernel keys or recipes. Client sources can use trusted
and neutral (Plugin Kit) entries; shared sources can use only neutral registry entries and relative
shared files. Dynamic imports, Vite query and glob imports, escaping asset URLs, and authored
Tailwind `@plugin`, `@config`, and `@source` directives are rejected.

Plugin dependencies map importer-local aliases to `{ packageId, scope }`. Only client sources may
import `@ryot-io/plugins/<alias>/<export>`, and only for a declared alias. `dependencySources`
supply, per alias, the dependency's client exports, its `client/**` and `shared/**` files, and its
compiled source catalog; `@ryot-io/plugin-build` supplies them for every declared alias. Planning
stages them with `stageDependencySources` (`src/dependency-staging.ts`, exported as
`./dependency-staging` for the build lint): each dependency package's non-test client and shared
TypeScript sources once, under `__dependencies/<alias>/` of the first alias that names it, with its
`shared/messages.generated.ts` generated from that catalog, and each
`@ryot-io/plugins/<alias>/<export>` mapped to the export's entry through TypeScript `paths`, so
imports type-check against the dependency's own source. A dependency whose catalog has no message
builder fails with `RYOT_CLIENT_MESSAGES`. The staged files are TypeScript reference files:
their own errors, and their own unresolved plugin imports, never fail the importing plugin. Type
checks set `hostRoots` to the compiler package's parent directory and the `node_modules` holding
TypeScript, so a path that a staged file imports or references outside them reads nothing from
disk. An import of an export the dependency does not have fails with `RYOT_CLIENT_PLUGIN_EXPORT` at
the import's line, naming the export and listing the dependency's exports; a declared alias without
dependency sources has no exports. Authored plugin imports
resolve at Vite's import boundary to `@ryot-io/plugins/<scope>/<packageId>/<export>`, stay
external, and resolve through the page import map; dependency sources never reach Vite.

Script policy uses the authored TypeScript ASTs from the semantic project. It checks imports,
re-exports, import types, dynamic imports, globs, and static asset URLs without treating comments or
strings as code. The top-level `client/` or `shared/` region determines authority; nested directories
with those names do not change it. Compiler-generated declarations are not authored sources.

`@ryot-io/plugin-ui-sdk/markdown` is an exact trusted registry entry. Its Markdown and directive
dependencies are private implementation details; plugin sources cannot import them directly.

Base UI and Motion are private UI SDK dependencies included in the shared runtime. The SDK
exports the styled controls and motion primitives through its existing approved entry points.
`html-to-image` is a private client SDK dependency that the runtime emits as a lazy chunk,
loaded only when the host asks a frame for a preview capture.

`@ryot-io/i18n` is likewise private to the SDK. Plugins render messages through the client SDK's
`useMessages` and `useT`, and build them with the neutral `@ryot-io/plugin-kit/messages` entry. The
runtime build aliases `@formatjs/icu-messageformat-parser` to its `no-parser.js` entry, since
catalogs arrive pre-parsed over the bridge.

## Compilation Stages

Effect schemas in `src/input.ts` define package inputs and public exports. Their derived types are
the public compiler types.

`src/planning.ts` validates the package input. `src/compile.ts` checks source limits, UTF-8, import
and stylesheet policy, TypeScript semantics, and public export contracts without running Vite.
`src/module.ts` stages validated sources, runs one minified production Vite module build, checks
emitted files and references, and finalizes the artifact. Validation and stylesheet generation are
isolated in `src/generated-source.ts`.

`analytics-section` exports are checked as `ComponentType<AnalyticsSectionProps>` through the public
client SDK contract. Their manifest registrations may name only same-owner analytics exports; those
declarations also participate in the existing client declaration hash.
Combined authored client/shared source and raw asset input is limited to 2 MiB; the generated
message builder is bounded by the catalog limits instead. Individual raw assets remain limited to
256 KiB. Each dependency package's staged TypeScript sources and generated message builder are
limited to 2 MiB and all dependency packages together to 4 MiB, by `PLUGIN_DEPENDENCY_LIMITS` from
`@ryot-io/contract`, failing with `RYOT_CLIENT_DEPENDENCY_SIZE`. Emitted artifacts have a separate 8 MiB limit.

## Vite Module

The compiler builds an ES2022 ESM module with a relative base, production React JSX, and minified
JavaScript and CSS, with source maps disabled. Trusted packages and declared plugin dependencies remain external, resolved
through the composed document's import map. Vite resolves plugin-local imports and assets.

The official `@tailwindcss/vite` plugin processes a compiler-owned stylesheet. Automatic scanning is
disabled with `source(none)`, and explicit `@source` entries cover plugin TypeScript and
both client SDK source roots. The Tailwind and SDK themes are imported by reference, so `module.css`
holds only utilities and authored CSS. Vite owns nested and multiple authored CSS imports, ordering,
URL rewriting, deduplication, and assets.
Emitted JavaScript references are inspected with the shared Rolldown parser. Emitted CSS imports
and declaration URLs are inspected with PostCSS and its value parser; comments and string content
are not treated as references. The client compiler rejects nonliteral dynamic imports in plugin
modules. The runtime's generated bootstrap entry only calls the SDK's `./bootstrap` composition
bootstrap, which plugin source cannot import.
Both output validators share URL classification and query/fragment stripping. Plugin modules allow
declared dependencies and external URLs, but local references must name a root output file and must
not contain `..`. Runtime module imports reject external URLs except `data:` and resolve local paths
relative to the containing file, allowing nested traversal only within the artifact. Runtime asset
URLs can remain external; JavaScript imports must target JavaScript, and CSS imports cannot target it.

The shared runtime emits `runtime.css` with the fonts, the full Tailwind theme variables, preflight,
the SDK theme and palette, and document base rules. Every composition links it from the same public
artifact URL. Both stylesheets declare the same cascade layer order, so document link order does not
change precedence.

## Artifact Identity

The archived plugin artifact contains `module.js`, `module.css`, and emitted chunks and assets.
Approved SDK and React imports resolve to one shared image-built runtime through the composed page's
import map. Declared plugin imports resolve to the installed dependency's module. Routes and automatic
entity presentations are selected from the current authorized catalog when the page is composed;
database IDs are not embedded in the plugin module.

Vite may also emit `chunk-[hash].js` and `asset-[hash][extname]` files. Multiple and nested authored
CSS imports are resolved into `module.css`; Vite owns asset URLs. Every emitted path, MIME type,
local reference, file count, per-asset size, and total size is validated. Each module records its
static imports using emitted filenames for local chunks and bare specifiers for external modules.
The hash covers output bytes, content types, static imports, package identity (the name of kernel
inputs), and compiler and protocol identity. Final files are sorted by name.
Compiler version 1 identifies minified module artifacts. Kernel artifacts record the
artifact format, API, compiler and bridge versions in their identity; change the matching constant in
`@ryot-io/plugin-client-contract` when compiled output, the SDK runtime or the bridge stops accepting
earlier builds.
Hashes also cover the canonically sorted import targets and, for authored plugins, the client
declaration hash. Archives require that declaration hash to match the manifest.
The pure executable-text codec in `@ryot-io/ts-utils/executable-text` retains valid UTF-8 bytes,
including a leading BOM, and rejects strings that would require replacement during encoding. Artifact
hashing uses those bytes. The artifact identity implementation is owned by
`@ryot-io/plugin-client-contract`.

Installing an archive trusts its compiled client executable bytes. The server checks archive
structure, executable UTF-8, hashes, limits, MIME types, and manifest consistency; it does not prove compilation
provenance. Image-owned artifact hashes are public, and other artifacts require capabilities.
Compositions reference these immutable modules; their HTML documents are dynamic and no-store.

## Server Worker

`./worker` is a long-lived `@ryot-io/compiler-worker` host. It compiles
`CLIENT_COMPILER_WARM_UP_INPUT` from `./warm-up` before it accepts jobs and then serves one JSON
request per line, so a plugin compile type checks only its own sources against already-loaded SDK and
React declarations.
`src/protocol.ts` owns Effect codecs for canonical base64 source and artifact bytes. Requests contain
`input`, `workspaceParentPath` and `workspaceJobId`; responses contain either
`{ success: true, value: { artifact } }` or `{ success: false, error }` with bounded compiler
diagnostics. The worker never executes authored code. Runtime compiles trust the SDKs and their
dependencies; under environment verification their type errors fail with
`RYOT_CLIENT_COMPILER_ENVIRONMENT` instead of being attributed to the authored source.
The source worker runs its exported `runClientCompilerWorker` entry when executed directly; the
packaged server worker imports and calls the same entry.

`./supervisor` exports `makeClientCompilerSupervisor`, which runs the worker in a supervised pool. Its
`compileKernel` and `compilePlugin` accept the kernel and plugin variants of
`PluginClientCompilerPackageInput` and return a `ClientRuntimeArtifact` or `PluginClientArtifact`, failing
with `PluginClientCompilerFailure | CompilerWorkerUnavailable`. CPU-time
overruns, memory overruns, and oversized responses fail the job with `RYOT_CLIENT_COMPILER_TIMEOUT`,
`RYOT_CLIENT_COMPILER_MEMORY`, or `RYOT_CLIENT_COMPILER_PROCESS` diagnostics; a worker that cannot
start, exits, outlasts the elapsed-time limit, returns an invalid result, or loses memory supervision
fails with
`CompilerWorkerUnavailable`. Job workspaces stay beneath the compiler package so ordinary package
resolution finds its declared dependencies in both source and packaged layouts, and the pool removes
each one after its job. Limits are two concurrent workers, 30 seconds of CPU time and 90 seconds
elapsed per job, a 60-second
warm-up timeout, a 5-minute idle timeout, 1 GiB sampled Linux process-tree memory with recycling above
768 MiB, and a 384 MiB `GOMEMLIMIT` for the native TypeScript server.

`kernel/backend/src/modules/plugins/builds/client-compiler.ts` owns `ClientPluginCompiler.layer`, which
resolves the source or packaged worker path for the supervisor, so every server plugin build shares
one pool. The build port reports `CompilerWorkerUnavailable` as an unavailable build; compilation
itself has no database or publication effects.

Server builds emit `plugin-client-compiler-worker.js` and `smoke-compiler-workers.js` alongside the
server bundle. The runtime image installs only the production dependency closure of the two compiler
packages and `@ryot-io/plugin-build`, which `turbo prune` derives from their manifests, and runs the
smoke script as its runtime user during the image build. Run the smoke script with an optional
worker path to exercise another packaged layout. Its workers verify their environments, then it
compiles TSX, SDK imports, Tailwind, authored CSS and an SVG, and checks the emitted artifact
references. It also lints a screen with an unhandled SDK promise and requires the build lint to
report it.

## Authoring Reference

`./sdk-reference` exports `generateClientSdkReference()`, an Effect requiring `FileSystem`. It
resolves only Plugin Kit and client/UI SDK entrypoints admitted by the compiler dependency registry and uses the
same TypeScript project settings and public export resolution as authored compilation. The output
contains a `client-sdk` topic, with the supported imports and a pointer to the `plugins/screens`
docs topic for presentation guidance, then sorted exports, signatures and component props per
import. Each export and SDK-declared member carries its declaration's doc comment as `/** … */`,
without JSDoc tags. It contains no timestamps or machine paths.
Server builds package this generated Markdown for the assistant; unbundled development generates
from current SDK sources. No generated API inventory is maintained in source control.
