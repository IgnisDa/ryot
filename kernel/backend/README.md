# Kernel Backend

The backend kernel implements domain-independent services. Plugins supply domain schemas, source
normalization, provider scripts, and lifecycle behavior; `apps/server` assembles the runtime.

## Module Surfaces

Each directory under `src/modules` is a module. Other modules and their tests
reach it only through its `layer.ts` and `service.ts`, at the module root or one feature folder down,
its `*test-support.ts` files, and the ports and shared types its zone names as public files. A
repository is public only when it is the module's documented read API or other modules write its
table inside their own transactions. The fallow boundary zones in the root `.fallowrc.json`
enforce this. Boot and the end-to-end `test-support` module compose and seed across modules, so they
belong to no zone.

## Persistence And Transactions

Routes decode requests and call services. Services own access control, business rules, and transaction
boundaries; repositories own row normalization and persistence through their captured
`DatabaseSession`. Owners acquire private repositories and transaction-aware helpers through factories.
Their `session.run` selects the active executor and maps native database failures.
Shared writes join the caller's transaction without passing raw executors between services. Owners
that require a top-level transaction reject an already active one. State a feature keeps for one
transaction, such as the locks it holds or a catalog reading, is keyed on the transaction's
`WriteTransaction` through `writeState`, never on the executor. A savepoint's writes get their own
`WriteTransaction`, so rolling the savepoint back drops what they took.

Runtime writes from imports, collections, provider population, reminders, signal schedules, jobs,
the change sets scripts return, bootstrap, the entity editor, and HTTP commit
through [`ChangeSets`](src/modules/changes/README.md), whose owning services prepare and persist each
part. [Backup restore](src/modules/backups/README.md) is a separate command over the same repository
writes. Batch inserts go through the repository's `insertMany`, built on `insertRows`
(`src/platform/db/insert-many.ts`): one statement per batch of `INSERT_BATCH_ROWS`, binding one array
per column and `unnest`ing them, so a statement's parameters do not grow with its rows. A JSON column binds
as one JSON array document rather than escaped array text. Schema-backed entity,
event, and relationship properties are validated before persistence. Account preferences use the
canonical user-row schema and atomic validated patches; Better Auth sessions neither own nor expose
those preferences.

`DefinitionCatalog` reads each user's resolved plugins from the trigger-maintained `user_plugin`
table (see [user plugin state](src/modules/plugins/README.md#user-plugin-state)) and resolves
definition precedence and effectiveness in memory from them and persisted `definition_*` rows,
caching only immutable revision rows and kernel definitions; pinned declarations are read from those
revision rows. A write's preparation and each of its transactions read a user's installed plugins
once, under their `WritePreparation` or `WriteTransaction`. SQL readers, RyotQL among them, read the
committed catalog from `user_plugin` and the `user_*` views over it and the `definition_*` rows (see
[catalog views](src/modules/plugins/README.md#catalog-views)).
`DefinitionRepository` is the common reader; event and relationship readers add ownership-scoped
projections. Definitions contain stable plugin identity and local slugs, not user/domain records.
Signal definitions select formatters while kernel formatters remain kernel-owned. Revision rows are
immutable apart from recording their first activation, enforced by a startup-installed database
trigger.

## Durable Execution

One backend process owns each database. `apps/server` acquires a dedicated PostgreSQL session
advisory lock before migrations and holds it through shutdown. A second backend fails startup;
loss of the ownership connection interrupts application work. Stop the old process before starting
its replacement. Multiple backend processes require additional engineering.

Feature Layers compose dependencies; boot composes features. Upward effects use generic durable
queue hooks or transaction-scoped ports rather than reverse module dependencies. A write's
transaction admits its pinned [after-hook runs](src/modules/automations/README.md) and queues a
`script-run` job for each, along with its [fold jobs](src/modules/derived-values/README.md); the job
queue runs and retries them after commit.
`LifecyclePlanner` persists source-write planning, immutable triggers, recipients, and pinned runs in
the caller's transaction. It executes neither sandbox code nor workflows; execution starts after
commit. Provider population composes the import workflow, and external event creation runs
before-stage policies before committing pinned after hooks.

The [job queue](src/platform/jobs/README.md) is the only dispatcher: it claims, retries, delays and
recovers all background work. Work that needs no replay is a job queued in the transaction that causes
it. The frequent cron is one such job and queues its own next occurrence. Internal jobs can call Effect
operations directly using dependencies provided by feature or boot layers.

Activities and workflows use `makeActivity` and `implementWorkflow` from
`src/platform/workflow/scope.ts` and run on the kernel's
[PostgreSQL workflow engine](src/platform/workflow/README.md), which journals steps and runs each
execution in activation jobs. A workflow waits on a job with `awaitJob`. A script-execution workflow
runs its sandbox replays inside its activation, over the `workflow_step` journal it already holds, and
each background script run, after hook, workflow or model-written `execute` code, keeps one `script_run` history row for
`AUTOMATIONS_HISTORY_RETENTION_DAYS` (see [script execution](src/modules/scripts/README.md)). Kernel and script writes commit
synchronously through [`ChangeSets`](src/modules/changes/README.md); durable callers run the commit
inside an activity, where policies run through `LifecyclePolicies` as request work rather than
journaling them, and after hooks are dispatched as jobs.

Detailed behavior belongs to [automations](src/modules/automations/README.md),
[mutation admission](src/modules/mutations/README.md), [events and folds](src/modules/events/README.md),
[change sets](src/modules/changes/README.md), [imports](src/modules/imports/README.md),
[script execution](src/modules/scripts/README.md), and [sandbox isolation](../sandbox/README.md).

## Storage And Transport

The platform HTTP composition layer binds the validated AppConfig allowlist to the egress
client. Address policy owns both allowlist validation and destination classification. The egress
client receives its networks and resolver through the layer constructor.

Assets split upload intents in `modules/assets/uploads/`, permanent storage and managed records in
`modules/assets/storage/`, and file delivery in `modules/assets/routes.ts`. Temporary storage is
ephemeral local working space. Permanent uploads prefer fully configured S3 and otherwise use
persistent local storage.

An upload intent declares its size, and creating one reserves that many bytes. `makeStorageAllowance`
admits it under the user-write lock, capping each user's open intents by count and their reserved
bytes per kind: permanent intents plus unretired managed assets against
`FILE_STORAGE_USER_QUOTA_MIB`, temporary intents against twice the archive limit. Usage is summed from those
rows, so deleting an intent or retiring an asset releases its bytes. Clients send the bytes to the
intent's signed-ticket URL, never to the provider. `ObjectStorageService` enforces every write's byte
limit for both providers, and the transfer must match the declared size exactly. That request
completes the intent: a permanent upload becomes a managed asset and its intent row is deleted in the
same transaction; a temporary upload returns a token for one claim. Before that claim the server may store one derivative of a
temporary upload beside it, such as a plugin build, which is deleted with the upload.

Clients never delete managed assets. The frequent cron rechecks each asset's references 24 hours
after registration and every 24 hours after that, so in-flight work and open editors keep their
uploads. A check locks the row, so a concurrent writer either commits its reference first or sees the
retirement and is rejected. Unreferenced assets are retired, their object is deleted, and only then is
the row removed; a failed deletion is retried on the next run.

Unused provider entities are collected by the [graph retention](src/modules/entities/README.md#graph-retention)
rules. Idempotency keys expire as described in
[mutation admission](src/modules/mutations/README.md#idempotency-keys).

PostgreSQL is the only backing service. `platform/jobs` runs queued background work,
`platform/broadcast` tells subscribers about a change through `pg_notify` once its transaction
commits, and `platform/transient-values` holds expiring values such as tickets, grants, and script
caches. Broadcasts are not durable, so listeners recover on reconnect. See the
[live-updates protocol](../client/src/modules/entity-watches/README.md) and
[authentication/proxy rules](src/modules/accounts/auth/README.md).

The [MCP transport](src/modules/mcp/README.md) exposes the shared per-user agent registry at
`/api/mcp`, using API keys or resource-bound OAuth tokens.

## Tests

`test` runs host tests; `test:integration` runs the `*.integration.test.ts` files that need the
database or the sandbox sidecar. Integration runs go through `ryot-database-test`
(`src/testing/run-database-tests.ts`), which provisions one PostgreSQL for the run, reusing
`TEST_DATABASE_URL` when supplied, and then runs `ryot-test --integration`. It runs four workers
unless `--parallel=N` says otherwise. The server and database-backed plugins run the same command.

PostgreSQL connections are bounded by construction. The launcher migrates one template database and
sizes a started container's `max_connections` from the worker count; a supplied server must already
have that capacity or the run fails before any test starts. Each test file connects as its own role,
created on first use from `#testing/database`, whose `CONNECTION LIMIT` is the per-file budget, so an
over-budget file fails with an error naming its role instead of starving other workers. The role owns
an empty file database (`testDatabaseUrl`, `databaseLayer`) and clones migrated databases from the
template (`isolatedDatabaseLayer`). Test pools release idle connections after one second. A worker
drops its previous file's role when it starts the next one, and the launcher drops everything left at
the end of the run. Unnamed `layer(...)((test) => ...)` blocks are all built before a suite's first
test and kept until it ends; give repeated per-test harnesses a name so each one owns its lifetime.

Database suites isolate schemas or databases. Missing setup never
causes silent skips.

Use `assertExitFails` from `@ryot-io/testing/effect-assertions` for typed failures: structural
`Exit.fail` equality omits error messages. Operations only the e2e server has are described in
[`modules/test-support/README.md`](src/modules/test-support/README.md).

The [assistant repository](src/modules/assistant/README.md) stores owner-scoped conversations,
ordered messages, revision-fenced turns and immutable tool-call inputs/pins. Provider overrides
store encrypted keys independently and have no RyotQL catalog binding.

## Account deletion

Self-service deletion accepts only the signed-in account on a self-hosted instance with a first-party
session created within five minutes. Cloud issues an opaque handoff for website confirmation.
The admin DELETE request returns an operation ID. Poll `GET /api/instance-admin/deletions/:operationId`
with the admin token. Only `completed` means cleanup finished. An unknown ID or reset returns a null
status. Resubmitting deletion after interruption reuses the operation. Cleanup retains object paths
until success, then erases metadata and reset links from completed operations for that account.

Standard first-party sessions can obtain a user-bound signature for checking completed deletion.
`POST /api/account/deletion/check` accepts this proof after credentials expire. It returns true
only for a valid signature and a completed deletion for that same user. The proof grants no other
access. Rotating `SERVER_ADMIN_ACCESS_TOKEN` invalidates existing proofs.
