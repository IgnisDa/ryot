# Ryot architecture

Ryot is a self-hosted tracker platform. Media supplies catalogs, consumption, history, reviews, and
integrations. Fitness supplies workouts, templates, measurements, and derived progress. The kernel
supplies generic records, execution, and presentation. The website runs its own account and billing
flows. The browser extension and Kodi add-on are external input adapters.

Use this map to find the owning code before changing a feature. [Dependencies](dependencies.md)
records direct edges and the limits of the scan. [Decisions](decisions.md) records choices made
during governance and [progress](progress.md) links those choices to verification. Open work lives
in the [task pool](tasks.md).

## Entry points and direction

```mermaid
flowchart TD
    Server["Server assembly"] --> Backend["Backend features"]
    Server --> Archives["Shipped plugin archives"]
    Backend --> Platform["Database, jobs, configuration, and observability"]
    Backend --> Sandbox["Sandbox host and native runtime"]
    Backend --> Compilers["Backend and client compilers"]
    Client["Web and native client"] --> Transport["HTTP and live-update contracts"]
    Transport --> Backend
    Client <--> Bridge["Client-frame contract"]
    Bridge <--> Frame["Plugin SDK and iframe document"]
    Archives --> Frame
    Archives --> Sandbox
    Sources["Plugin manifests and source"] --> SDKs["Contracts, recipes, and SDKs"]
    Compilers --> SDKs
    Sources --> CLI["CLI plugin build"]
    CLI --> Compilers
    CLI --> Archives
    Website["Website and billing"] --> Instance["Instance admin contract"]
    Instance --> Backend
    Adapters["Browser extension and Kodi"] --> Backend
```

Arrows show major calls or artifact flow. The direct import graph is recorded separately.

- **Server.** `apps/server` assembles features, runs one-time data migrations, and declares shipped
  plugin archives. It owns the production build and compiler-worker smoke tests.
  [Server](../../apps/server/README.md)
- **Backend.** `kernel/backend` owns Effect feature services and PostgreSQL access. Routes delegate
  requests. Feature services own authority and transaction boundaries, and repositories own
  persistence. [Backend](../../kernel/backend/README.md)
- **Client.** `kernel/client` owns the React shell, Capacitor authority, generated routes and HTTP
  clients, authenticated query scopes, and iframe lifecycle. [Client](../../kernel/client/README.md)
- **Sandbox.** `kernel/sandbox` owns daemon, guest runner, protocol, and host supervision. The
  backend supplies ports for configuration, host calls, and authority.
  [Sandbox](../../kernel/sandbox/README.md)
- **Wire interfaces.** `contract` owns the HTTP API and shared schemas. `instance-contract` supplies
  the smaller website/admin interface. `plugin-client-contract` defines the iframe protocol,
  artifact model, and source policy. [HTTP contract](../../packages/contract/README.md), [instance
  contract](../../packages/instance-contract/README.md)
- **Query system.** `ryotql` owns static authored documents, catalog, binding, and semantic
  validation. `ryotql-recipes` owns reusable application queries and decoders. Plugins own their
  domain recipes. [RyotQL](../../packages/ryotql/README.md)
- **Definitions.** `definitions` owns declarations, the kernel baseline, and set validation shared
  by build and ingestion. `plugin-kit` supplies authoring APIs.
  [Definitions](../../packages/definitions/README.md), [plugin guide](../../packages/plugin-kit/README.md)
- **SDKs and rendering.** The backend SDK exposes sandbox authoring capabilities. The client SDK
  owns the frame runtime and queries. The UI SDK owns tokens and controls. Kernel renderers run
  through the same iframe pipeline. [Backend SDK](../../packages/plugin-backend-sdk/README.md),
  [client SDK](../../packages/plugin-client-sdk/README.md), [UI SDK](../../packages/plugin-ui-sdk/README.md), [renderers](../../packages/kernel-renderers/README.md)
- **Build tools.** Backend and client compilers own their respective policies and protocols. They
  share generic worker supervision, TypeScript and Vite infrastructure. CLI and archive packages own
  build and deterministic artifact encoding. [Backend compiler](../../packages/plugin-backend-compiler/README.md), [client compiler](../../packages/plugin-client-compiler/README.md),
  [CLI](../../packages/cli/README.md)
- **Messages.** `i18n` owns locales, message rendering, and catalog compilation. `kernel-messages`
  owns kernel strings. Plugins own their own catalogs. [Message
  model](../../packages/i18n/README.md), [kernel catalogs](../../packages/kernel-messages/README.md)
- **Domain implementations.** Plugin manifests declare schemas, sources, and operations. Backend
  scripts implement writes and integration adapters. Client screens render the domain, and
  environment-neutral definitions and recipes live in `shared/`.
  [Media](../../plugins/media/README.md), [Fitness](../../plugins/fitness/README.md)
- **Other apps.** Docs builds the public guides and configuration reference. Website owns purchasing
  and account fulfillment. The fixture plugin and e2e workspace exercise deployed interfaces.
  [Website](../../apps/website/README.md), [e2e](../../e2e/README.md)

## State and authority

- **Runtime configuration.** Backend config definition declares variables and defaults.
  `SystemConfigSource` reads input and `AppConfig` validates it at startup. Docs generates its
  reference from the definition and shipped plugin schemas. Website validates its own process
  environment.
- **Identity, credentials, preferences.** Backend account auth and its database tables own sessions
  and credentials, and the user row owns preferences. `OAuthTokenService` owns the client
  authorization record per server. Web credentials use an HTTP-only cookie, and native tokens use
  platform secure storage. [Auth](../../kernel/backend/src/modules/accounts/auth/README.md)
- **Plugins and declarations.** Package revisions and installation rows own persisted declarations.
  `DefinitionCatalog` resolves effective versions and caches immutable rows. `DefinitionRepository`
  supplies projections, and `definitions/snapshot` owns the snapshot model and conversion.
- **Entities, events, relationships, collections, and saved views.** The feature repositories own
  PostgreSQL writes. Services accept commands and assemble changes through `ChangeSets`. RyotQL
  reads use the effective catalog and viewer scope.
  [Changes](../../kernel/backend/src/modules/changes/README.md),
  [entities](../../kernel/backend/src/modules/entities/README.md),
  [events](../../kernel/backend/src/modules/events/README.md),
  [relationships](../../kernel/backend/src/modules/relationships/README.md),
  [collections](../../kernel/backend/src/modules/collections/README.md),
  [views](../../kernel/backend/src/modules/saved-views/README.md)
- **Hooks, folds, and scheduled work.** PostgreSQL transactions admit pinned lifecycle runs and
  enqueue associated work. Jobs own dispatch and retry, and workflows own replay and activity
  outcomes. Transaction scopes own per-write locks and catalog reads.
  [Automations](../../kernel/backend/src/modules/automations/README.md),
  [folds](../../kernel/backend/src/modules/derived-values/README.md),
  [jobs](../../kernel/backend/src/platform/jobs/README.md),
  [workflows](../../kernel/backend/src/platform/workflow/README.md)
- **Import and integration runs.** The imports module owns capture, durable results, and error
  reports. Integrations owns provider settings, ingress, and scheduling. Plugin parsers own source
  semantics. [Imports](../../kernel/backend/src/modules/imports/README.md),
  [integrations](../../kernel/backend/src/modules/integrations/README.md)
- **Assistant and authoring.** Assistant owns conversation, turn, inbox, and approval rows. Pages
  owns drafts, revisions, immutable artifacts, and scoped grants. Publications owns public
  live/snapshot bindings and visibility.
  [Assistant](../../kernel/backend/src/modules/assistant/README.md), [page
  authoring](../../kernel/backend/src/modules/pages/authoring/README.md),
  [publications](../../kernel/backend/src/modules/publications/README.md)
- **Assets and backups.** Managed asset intents and storage own object references and reclamation.
  Permanent data uses configured S3 or local storage. Backup archive and restore own historical data
  conversion and its persistence exception.
  [Backups](../../kernel/backend/src/modules/backups/README.md)
- **Client caches and navigation.** Authenticated query scopes and the SDK query cache own remote
  projections. Mutation hints and the entity-watch SSE transport reconcile changes. The router owns
  index/key, the shell owns active-entry authority, and the frame owns local screen state. [Entity
  interest](../../kernel/client/src/modules/entity-watches/README.md), [client
  runtime](../../kernel/client/src/modules/plugins/README.md)
- **Sandbox execution state.** Host supervision owns admission and recovery, the daemon owns isolate
  lifetime, and the workflow journal owns pinned durable call receipts. Script return values carry
  change sets for backend validation and commit.
  [Scripts](../../kernel/backend/src/modules/scripts/README.md),
  [sandbox](../../kernel/sandbox/README.md)
- **Billing and access.** Website billing owns provider event identity and fulfillment checkpoints.
  The backend instance owns access enforcement and the accounts it provisions.
  [Website](../../apps/website/README.md)

## Technology and operations

Bun, Turbo, Effect, and Oxlint support the workspace. The kernel server and website use Drizzle for
their PostgreSQL stores. Runtime schema boundaries in the kernel use Effect Schema. The website uses
its own stack and provider adapters. The React client and iframe documents share UI SDK components
and token styles. Vite builds the client, VitePress builds docs, and Rust builds the sandbox launcher
and daemon.

A single backend process owns a database through a PostgreSQL advisory lock. Durable work and
recoverable progress use database-backed queues and execution journals. Pub/sub is transient and
clients reconcile on reconnect. The server emits structured logs and supports optional OTLP.
Client errors at the HTTP, sandbox, and iframe boundaries carry typed messages. Historical
migrations and artifact readers have explicit compatibility obligations.

Linux production images assemble the client, server, shipped archives, and sandbox runtime.
CI smoke-tests candidate images for both architectures. Type/lint and catalog checks, unit suites,
PostgreSQL-backed feature tests, and browser/API e2e tests cover
different boundaries. The native sandbox confinement and Helm acceptance jobs validate production
assumptions in Linux. [Image pipeline](../../ci/images/README.md), [development guide](../../apps/docs/src/contributing.md)
