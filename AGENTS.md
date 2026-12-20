# Ryot Change Guidelines

## Documentation And Ownership

- Keep `AGENTS.md` to stable, non-obvious editing rules. Put architecture, protocols, runbooks, and rationale in READMEs. Describe only the current state; children must not repeat parent rules.
- Every workspace is `private`; `tooling/publishing` publishes those with a `publishConfig` to npm, under MIT except plugins. See `tooling/publishing/README.md`.
- Follow the code ownership map below. Kernel code, sandbox code, and shared wire schemas stay product-agnostic, including copy and fixtures. Plugins supply domain vocabulary and behavior; never branch on their IDs or slugs in the kernel.

## Code Ownership

| Path                                                                                  | Responsibility                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kernel/backend`                                                                      | Domain-independent backend services and persistence. See its [architecture](kernel/backend/README.md).                                                                                                                              |
| `kernel/client`                                                                       | React DOM client and Capacitor application.                                                                                                                                                                                         |
| `kernel/sandbox`                                                                      | Script isolation: native daemon, trusted guest runner, parent/daemon protocol, and host supervision. Backend ports supply configuration, authority, and host functions.                                                             |
| `apps/server`                                                                         | Backend assembly, one-time migrations, and shipped plugin archives.                                                                                                                                                                 |
| `apps/compiler` | Plugin compiler worker entry points and production image packaging. |
| `apps/docs`                                                                           | Documentation site (Astro Starlight), including the canonical plugin authoring guide and reference.                                                                                                                                 |
| `apps/website`                                                                        | Marketing site, accounts, billing, and support. It calls instances through `@ryot-io/instance-contract`. See its [README](apps/website/README.md).                                                                                  |
| `apps/browser-extension`                                                              | Browser extension that looks up the current page's media through Media plugin operation contracts.                                                                                                                                  |
| `apps/kodi`                                                                           | Kodi add-on that scrobbles playback to an instance.                                                                                                                                                                                 |
| `e2e`                                                                                 | API and browser integration tests. See its [README](e2e/README.md).                                                                                                                                                                 |
| `tooling/development` | Local environment setup and build version resolution. |
| `tooling/workspace` | Shared workspace check and fix commands. |
| `ci` | CI validation, benchmarks, and GitHub Actions. |
| `tooling/repository` | Workspace discovery and repository-wide checks. |
| `tooling/lint` | Custom Bun lint rules and fixtures. |
| `tooling/release` | Release preparation, notes and validation. |
| `tooling/publishing` | npm package validation, staging and publishing. |
| `infrastructure` | Deployment manifests, container images, and local development services. |
| `plugins/*`                                                                           | First-party domain plugins, with authored `manifest/`, `backend/`, `client/`, and environment-neutral `shared/` sources. Archives carry source; shipped archives add a prebuilt build cache.                                        |
| `packages/contract`                                                                   | Client-safe HTTP boundary, generic wire schemas, and plugin manifests.                                                                                                                                                              |
| `packages/plugin-client-contract`                                                     | Iframe bridge protocol, client artifact model, source policy, and shared client capability payloads.                                                                                                                                |
| `packages/plugin-kit`                                                                 | Environment-neutral plugin authoring helpers. Authoring documentation lives in `apps/docs/src/content/docs/plugins`.                                                                                                                |
| `packages/plugin-client-sdk`, `packages/plugin-ui-sdk`, `packages/plugin-backend-sdk` | Environment-neutral plugin-facing APIs and UI components.                                                                                                                                                                           |
| `packages/cli`, `packages/plugin-archive`                                             | The `ryot` CLI that writes and pushes plugin archives, and deterministic archive reading/writing.                                                                                                                                   |
| `packages/plugin-build`                                                               | Plugin build pipeline, backend/client compilers, shared TypeScript/Vite/worker infrastructure, and plugin linting, shared by the CLI and the server.                                                                                |
| `packages/ryotql`, `packages/ryotql-recipes`                                          | Query documents, the logical catalog and semantic validation, application recipes, and control resolution; domain recipes live in each plugin's `shared/`.                                                                          |
| `packages/definitions`                                                                | Definition model, kernel baseline definitions, and definition-set validation shared by ingestion and `ryot plugin build`.                                                                                                           |
| `packages/brand`                                                                      | Brand colors, surfaces, radii, elevation and fonts shared by the client, plugins, website, docs, emails and extension. See its [README](packages/brand/README.md). |
| `packages/i18n`                                                                       | Environment-neutral message model, ICU runtime, locale utilities, React binding, and the shared catalog compiler. See its [README](packages/i18n/README.md).                                                                        |
| `packages/kernel-messages`                                                            | Kernel message catalogs, their build and reference checks, and the typed `kernelMessage` builder.                                                                                                                                   |
| `packages/kernel-renderers`                                                           | Kernel-shipped saved-view renderers compiled as client plugin sources.                                                                                                                                                              |
| `packages/plugin-templates`                                                           | Plugin templates that agents start private plugins from, typechecked as plugin sources.                                                                                                                                             |
| `packages/config`                                                                     | Typed configuration definitions (`defineConfig`, `definePluginConfig`) and the configuration reference model.                                                                                                                       |
| `packages/instance-contract`                                                          | HTTP interface shared by the website and an instance.                                                                                                                                                                               |
| `packages/email-templates`                                                            | React email templates rendered by the backend and the website.                                                                                                                                                                      |
| `packages/languages`                                                                  | Environment-neutral ISO 639 lookup.                                                                                                                                                                                                 |
| `packages/product-facts`                                                              | Product facts the website and the docs both state: search sources, imports, integrations, notification channels, Pro features and the Compose file. |
| `packages/ts-utils`                                                                   | Environment-neutral, product-agnostic helpers (ordering, bytes, hashing, JSON, metrics). Plugins reach them only through Plugin Kit.                                                                                                |
| `tooling/testing`                                                                    | Shared test infrastructure: runners, the PostgreSQL container, assertions, and fakes.                                                                                                                                               |
| `packages/release-notes`                                                              | Release-note fragments, release rendering, and release versions shared by the release tooling. Authors follow [`.changes/README.md`](.changes/README.md).                                                                           |

## Engineering

- Make the smallest correct change; add no unrequested functionality or abstractions.
- Ryot is greenfield. Add no compatibility paths or retained obsolete APIs, including SDK exports. Explicit legacy exceptions in child `AGENTS.md` files are exempt.
- A plugin manifest's recorded Ryot release is the only compatibility marker in plugin archives; add no other. Keep the remaining artifact, backup, protocol, compiler, and API version constants unchanged. Outside legacy exceptions, do not name code after versions.
- Import from defining modules. Re-exports and aliases are allowed only at aggregation points declared in child instructions.
- Default to no comments. Explain only non-obvious constraints the code cannot express; remove redundant or stale comments when editing.
- Ask before adding type-checker bypass casts or lint suppressions. The documented `asyncFunction` exemption is the only standing exception.
- Application-owned asynchronous work uses Effect. Native Promises belong at platform/framework boundaries; use readable async/await there with the narrow documented exemption, not Promise chains.
- Model-written `execute` code is a platform boundary: its generated wrapper exposes an async/await `ryot.call` client over the Effect host.
- Resolve dependencies in service constructors and feature-owned Layers; boot Layers compose features. Use `Effect.fn`/`Effect.fnUntraced` for reusable operations and `Effect.gen` for local flow.
- Derive types from Effect Schema and existing types. Build queries with `@ryot-io/ryotql` and named recipes; colocate result schemas, decoders, and types with recipes. Consumers never parse generic `RowItem` values; reusable wire codecs belong in `@ryot-io/contract`.
- User-facing text crosses boundaries (HTTP, iframe bridge, sandbox host calls, the database) only as a `Message`, rendered at the edge, and is composed with ICU arguments or locale formatters, never string joins; boundary errors carry `reason: Message` (see `packages/contract/README.md`). Release notes are the one exception: their entries cross HTTP as English Markdown (see `packages/release-notes/README.md`).
- Key rolling queries by stable selections; compute moving timestamps from the supplied clock during execution.
- User-facing pagination uses shared SDK primitives; load-more indicators follow `isFetchingNextPage`, never generic `isFetching`.
- Plugin layouts use bridged `compact` and safe-area values, not iframe media queries or `env()`.
- Reordering uses shared platform haptics; plugins never invoke native APIs.

## Copy And UI

- Follow the [copy and UI guide](apps/docs/src/content/docs/plugins/authoring/copy-and-ui.md) for interface text, terminology, layout, and motion.
- User-facing text describes the person's task, never the machinery: no IDs, slugs, package IDs, revisions, schema names, queue or provider states, or byte limits. Administration screens may show technical detail an administrator needs.
- Hints, descriptions, empty states, and loading states never repeat their label, title, button, or the page intro; disabled buttons never carry instructions.
- Badges mark only exceptional or non-default states; normal states get none.
- In the kernel client and plugins, build UI from UI SDK primitives, theme tokens, the theme type scale, and `AppIcon` size tokens: no arbitrary pixel sizes, CSS uppercase on translated text, or cards inside cards.
- Animate continuously only while work is in flight and once only on a state change or user action; never present sample data as the user's.
- When an English message changes meaning, or a key is renamed or deleted, apply it to every locale of that catalog.

## Testing

- Each test and parameterized case must catch a distinct, realistic regression. Extend existing coverage when possible. Keep cross-layer tests where the boundary can fail independently.
- Avoid mirroring configuration, static copy, styling, library behavior or TypeScript assignments. Compile-time tests may constrain Ryot-owned generics. When removing a helper, check its unique guarantees on the live path.
- Keep assertions inline and extract duplicated setup, not intent. Use package assertion helpers for test-only narrowing.
- DOM tests use `.test.tsx`; node tests use `.test.ts`. The shared test runner (`ryot-test`) selects the environment; do not add environment docblocks.
- Name tests that need the database or the sandbox sidecar `*.integration.test.ts`; only a package's `test:integration` script runs them.
- Do not use module mocks, spies, mock functions, or fake timers. Inject Effect Layers, TestClock, plain recording functions, and package-owned harnesses instead.

## Workflow

- Stay within the agreed scope. Ask before widening it; do not start another review round after findings are addressed.
- A change people running or building on Ryot would notice adds a fragment following [`.changes/README.md`](.changes/README.md); otherwise its pull request carries the `no-release-note` label. Run `bun tooling/release/release-note.ts <base-branch>` before opening a pull request.
- Cut releases with `.agents/skills/release`.
- Re-run a failed CI job once only when its log shows a timeout and no assertion failure, and report the re-run; investigate every other failure.
- `check` only verifies; run `fix` to format and apply lint fixes.
- During implementation, make affected package/app checks pass before running their tests. Both must pass before review; include results in the handoff.
- Use root-level Turbo `--filter` runs without passthrough arguments for non-e2e package validation so final runs reuse caches. Do not force reruns, disable caching, or clear caches unless explicitly requested or needed to investigate a confirmed cache problem.
- Reviews are read-only. Reviewers report findings without editing files or rerunning checks/tests.
- For code changes, complete implementation and review fixes, then execute `.agents/skills/codebase-cleanup` in the main session.
- Run repository-wide checks only at the end. For code changes, `bun run check` must pass before running tests for only the affected packages/apps with root-level Turbo `--filter` runs; both must pass before completion. Run only affected e2e files, never the whole suite.
