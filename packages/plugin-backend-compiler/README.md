# Sandbox Compiler

`@ryot-io/plugin-backend-compiler` compiles backend TypeScript into format-1 sandbox ESM. It owns sandbox
source policy, manifest extraction, workflow checks, compiler limits, and sandbox diagnostics. It
uses `@ryot-io/vite-compiler` for the complete Sandbox ESM build profile and scoped workspace.

## Public Entrypoints And Callers

| Entrypoint                                | Public surface                                                                                                                                   | Main callers                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| `./worker`                                | Long-lived compiler worker that warms up and then serves one JSON request per line                                                               | The supervisor, as the source or packaged worker path           |
| `./supervisor`                            | `makeSandboxCompilerSupervisor` and `makePluginPackageCompilerSupervisor`                                                                        | The kernel `SandboxCompiler` and the packaged-worker smoke test |
| `./warm-up`                               | `SANDBOX_COMPILER_WARM_UP_SOURCE`, the script each worker compiles before accepting jobs                                                         | The worker and the packaged-worker smoke test                   |
| `./builtins`                              | `compileBuiltInSandboxEntry` and `compileSandboxPackageEntries`                                                                                  | Built-in compiler tests and backend tooling                     |
| `./plugins`                               | `compilePluginSandboxEntries`, `compilePluginSandboxSourceEntries`, and entry-path helpers                                                       | Kernel source-zero generation and sandbox runner tests          |
| `./plugin-manifest`                       | `compilePluginPackage`, `compilePluginManifestModule`, `derivePluginSandboxScripts`, `compilePluginManifestScripts`, and `compiledPluginModules` | Local `ryot plugin build` and compiler tests                    |
| `./script-metadata`                       | `declaredScriptMetadata`, the compile-free metadata view of a declared plugin script                                                             | Kernel plugin ingestion                                         |
| `./protocol`, `./diagnostics`, `./limits` | Worker wire types, diagnostics, and shared limits                                                                                                | Kernel supervisors, runtime services, and CLI code              |
| `./runtime-build/*`                       | Trusted dependency registry, payload, source walking, and process capture                                                                        | Kernel build and server runtime-image verification              |

Compile functions require `FileSystem`, `ViteBuildService`, and `TypeScriptSession`; callers provide
`compilerPlatformLayer` from `@ryot-io/vite-compiler/platform` at their entrypoint, so every compile in that scope shares one
TypeScript server. `compilerEnvironmentLayer` also type-checks the SDK and other
resolved dependencies to verify the compiler environment. Standalone user scripts enter through `./worker`. Built-ins and plugin manifest scripts use the same
semantic and Vite Sandbox ESM build stages, but retain their separate public APIs and metadata checks.

`derivePluginSandboxScripts` and `compilePluginManifestScripts` take the package's compiled
source-locale catalog, and `compilePluginSandboxSourceEntries` accepts one; kernel source-zero
generation passes the kernel catalog. Package compiles reject an authored `shared/messages.generated.ts`; with a
catalog, the compiler generates the typed `catalogMessage` builder there from
`@ryot-io/plugin-kit/messages-module`. The builder is bounded by the catalog limits rather than the
per-file source limit, and a catalog over those limits fails with `RYOT_PLUGIN_MESSAGES`.

## Plugin Packages

`compilePluginPackage` compiles a whole plugin package from its source files: the scripts, which
`derivePluginSandboxScripts` derives from the `backend/` and `shared/` sources, and the manifest
module, which `compilePluginManifestModule` compiles from the `manifest/` and `shared/` sources.
Sources of other regions are ignored. The manifest module is `manifest/plugin.ts` as one sandbox
module with the runtime modules it imports; it is not a definition, so it has no definition shape,
execution metadata or workflow checks, but it shares the compiled-size limit of scripts. It carries
no source map: it only declares the manifest, and a large manifest's map would take much of that limit.

Each region has its own import policy. Backend sources may import the approved SDK entry points and
any relative source. Shared sources may import only the Plugin Kit entry points in `PLUGIN_KIT_IMPORTS`
and other shared sources. Manifest sources may import what shared sources may, plus
`@ryot-io/plugin-kit/manifest` and `@ryot-io/plugin-kit/config`, and relative sources in `manifest/` or
`shared/`. A violation fails with `RYOT_IMPORT`.

## Build Pipeline

The compiler creates a TypeScript 7 no-emit project, inspects each entry's import policy and
definition shape, and then reports bounded semantic diagnostics for the project files. Program and
configuration errors outside the project, and dependency type errors under environment verification,
fail with `RYOT_COMPILER_ENVIRONMENT` instead of being attributed to the script. Only inspected entries reach
validation of execution metadata, declarations, workflows, and literal manifests; validated entries
compile with bounded concurrency. A semantic or policy failure never reaches the build stage.

Standalone and package adapters use the same validated-entry stage for manifest identity, execution
metadata, workflow imports and determinism, declaration matching, and capabilities. Standalone entries
reject relative imports; package workflows validate their reachable local source graph.

## Execution Metadata

Each entry is analyzed inside the same bounded TypeScript project used for semantic checks. The
analyzer follows used local declarations, ordinary helpers, closures, direct host-method references,
and local forwarding methods. It emits sorted, entry-local capabilities plus required and optional
configuration keys, OAuth connection fields, and executable dependencies. Child executables do not
add grants to their parent. Workflow replay has no local host capabilities; workflow metadata keeps
its own analyzed configuration and executable-dependency facts.

The default export is a direct call to one definition helper imported from its own module:
`defineOperation`, `defineQuery`, `defineWorkflow`, `defineAutomation`, `defineAutomationPolicy`,
`defineFold`, or `defineProvider`. The helper fixes the kind. Queries and automation policies may use
only the policy-safe host capabilities and never depend on workflows. Its `slug`, `name`, an automation's
`trigger.inputProjection` and a provider's `operations` keys are read from the call as literals or
module-level `const` literals. The `operations` keys become the provider's `providerOperations`; a
provider declares `assetInputs` exactly when it has `assets` and `translationInputs` exactly when it
has `translate`, and only `related` and `search` admit `relatedInputs` and `searchOptionsSchema`.
Capabilities and execution
requirements are never authored. Source-authored fields and compiler-derived execution metadata
remain separate when local plugin builds derive and validate script records. Runtime installation
validates archive metadata and hashes without recompiling or proving that metadata came from source.

Configuration calls must be direct and use a literal object with finite required and optional key
lists. `activity`, `child`, and `executeWorkflow` calls must use direct typed references or finite
alternatives for their executable targets. Configuration, OAuth, and executable-reference method
aliases are unsupported. Non-finite host indexing, reflection or type-erasure of host objects, and
host escape to unresolved or external functions are rejected rather than guessed. Finite dependency
targets and OAuth fields are checked from their call arguments. Plugin script derivation rejects an
`activity` target in the same plugin that is not an operation (`RYOT_DEPENDENCY`), because the kernel
requires activities to return `{ output, changes? }`.

Analysis is project-bounded; exhausting its 100,000-step limit fails with `RYOT_ANALYSIS_LIMIT`,
never partial metadata.

`SANDBOX_SDK_INTRINSICS` in the backend SDK maps filesystem/network helpers to capabilities by
canonical module/declaration identity, not local aliases. `src/compiler-capabilities.test.ts` covers
that identity, forwarding, per-entry metadata, and analysis limits.

A build acquires a scoped workspace through `@ryot-io/vite-compiler` and stages the package under
`source/`. A workspace may use the supervisor's `parentPath` and `jobId`, and its scope removes the
workspace. A standalone user script builds its single entry with `buildSandboxEsm`; built-ins and
plugin manifests build every validated entry of one package with `buildSandboxEsmPackage`, which
stages the package once and reuses that workspace for each entry. A provider entry builds once per
declared operation: each build reads the entry with only that operation left in `operations` and
with the imports only the other operations used blanked out, line breaks kept so source maps stay
authored. Each module therefore evaluates only what its operation reaches, and its manifest declares
that operation and its own runtime imports. An import with no value bindings, such as
`import "./setup"`, is kept in every operation's module, so a module needed for its side effects is
imported that way. The entry's manifest script declares every operation and the union of their runtime
imports, and the archive stores one module per operation.

The [Sandbox ESM profile](../vite-compiler/README.md) owns single-module ES2022 emission and output
auditing. Plugin source maps retain relative authored paths/line mappings without `sourcesContent`;
runtime frames resolve against the compiled module. Servers build private plugins from their
archived source with this compiler in supervised workers; shipped system plugins install from their
archive's cache without it.

The sandbox's `tooling/runtime.ts` assembles the trusted runner and runtime payload; the backend's `tooling/kernel-scripts.ts` generates kernel script files.
`src/runtime-build/` owns the generic registry and deterministic payload construction, bounded source
watch inputs, and process capture for the production runtime-image verification. The compiler package
does not depend on kernel modules.

`SANDBOX_RUNTIME_REGISTRY` in the backend SDK is the authority for external runtime specifiers;
`SANDBOX_RUNTIME_EXTERNAL_SPECIFIERS` is derived from it. Other approved SDK entries are bundled via
exact aliases. Effect, RyotQL, languages and compression runtimes are built from their Plugin Kit
entries; bare `effect` is an alias of the Plugin Kit Effect runtime. An `sdkInternal` runtime, such as
`@ryot-io/plugin-backend-sdk/ryotql-execution` behind `executeRyotqlRecipe`, is external in compiled
scripts but not importable by plugin sources: `/core` re-exports it, so scripts reach it through
the shared runtime instead of bundling it. Plugin Kit and the backend SDK declare
`sideEffects: false`, so a script bundles only the re-exported modules it uses.

`@ryot-io/plugin-backend-sdk/markdown` is a data-tier runtime module. The dependency-free
`@ryot-io/plugin-backend-sdk/markdown-text` entry point is compiler-bundled and does not raise the snapshot tier.

## Output Audit

`@ryot-io/vite-compiler` validates the exact output, normalizes source maps, and audits emitted runtime
imports. The audit rejects Node, Bun, npm, remote, and JSR imports; CommonJS loading; browser-only Vite
helpers; and any external specifier not in the exact runtime list. The sandbox compiler maps Vite
diagnostics into its public diagnostic model and enforces the compiled-size limit.

## Host, Supervision, And Limits

Bun is used for the worker host, dependency resolution, filesystem Layer, and worker packaging. The
compiled sandbox module executes in a fresh V8 isolate inside `ryot-sandboxd`.
Worker dependencies resolve from the installed plugin-backend-compiler package, including when the worker
is bundled into a different directory.

`makeSandboxCompilerSupervisor` runs `./worker` in a `@ryot-io/compiler-worker` pool for standalone
scripts, and `makePluginPackageCompilerSupervisor` runs it in a separate pool for plugin packages. A
worker request is either a script `{ source }` or a package `{ files, catalog }`, whose response holds
the derived scripts, their compiled modules and the manifest module. Each worker
compiles `SANDBOX_COMPILER_WARM_UP_SOURCE` before it accepts jobs and then stays warm, so a job type
checks only its own source against already-loaded SDK declarations. The pool passes each job a
workspace address and removes that workspace after success, failure, cancellation, timeout, or forced
termination. The supervisor bounds source size before dispatch and decodes the returned manifest.
CPU-time overruns, memory overruns, and oversized responses fail the job with `RYOT_COMPILER_TIMEOUT`,
`RYOT_COMPILER_MEMORY`, or `RYOT_COMPILER_PROCESS` diagnostics; a worker that cannot start, exits,
outlasts the elapsed-time limit, returns an invalid result, or loses memory supervision fails with
`CompilerWorkerUnavailable`.

Runtime jobs trust the SDK and its dependencies. The server image build runs the smoke script, whose
workers verify the full environment with `--verify-environment`; SDK type errors then fail the build
with `RYOT_COMPILER_ENVIRONMENT` instead of reaching runtime compiles.

Script compiler limits are two concurrent workers, 5 seconds of CPU time and 20 seconds elapsed per job (below
the 30-second sandbox execution timeout), a 30-second warm-up timeout, a
5-minute idle timeout, 768 MiB sampled Linux process-tree memory with recycling above 512 MiB, an
8 MiB response, 256 KiB source, 1 MiB compiled JavaScript, 100 diagnostics, and 256 KiB diagnostic
output. The native TypeScript server's `GOMEMLIMIT` is 256 MiB: lower budgets sit below its working
heap and make the Go collector dominate warm compiles. This is a soft Go GC budget; the pool still
kills the worker when the full process tree exceeds the hard memory limit.

`PLUGIN_PACKAGE_COMPILER_LIMITS` size the package pool for the largest first-party package, Media,
whose compile takes about 22 seconds of process-tree CPU, a 1.9 GiB process-tree peak and a 27 MB
response, with its warm worker otherwise idle. The pool runs one worker with 60 seconds of CPU time
and 3 minutes elapsed per job, 3 GiB hard memory with recycling above 1.5 GiB, a 64 MiB response,
16 MiB of total source and a 1-minute idle timeout. At most four jobs wait for it; another job fails
at once with `CompilerWorkerUnavailable`. Its `GOMEMLIMIT` is 1 GiB: at 512 MiB the native
TypeScript server's collector raises Media's compile to over 4 minutes of CPU.

The assistant's `@ryot-io/plugin-backend-sdk/agent` entry point is importable only by standalone
sources, never by plugin packages. Its `defineAssistantProgram` uses the same direct-definition
analysis and compiler-derived host metadata. It does not create a separate compiler or capability
policy; backend agent authority restricts the capabilities accepted for a run.
