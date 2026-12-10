# Plugins

Plugins own package and installation state; `definitions` exposes their declarations and `scripts`
executes their code.

| Directory        | Owns                                                                          |
| ---------------- | ----------------------------------------------------------------------------- |
| `packages/`      | Archive validation, ingestion, system package sync, and immutable revisions   |
| `builds/`        | Server builds of plugin source trees                                          |
| `installations/` | Per-user installation lifecycle and availability                              |
| `configuration/` | Encrypted execution configuration and its revisions                           |
| `preferences/`   | Non-secret per-user settings                                                  |
| `catalog/`       | Resolved availability, readiness, rate-limit policy, and catalog invalidation |
| `operations/`    | Product-facing plugin operation entrypoints                                   |

Operation callers may supply their transport-owned expected OAuth resource. Authentication still resolves
the authoritative credential and user through `AuthService`; HTTP callers default to the API audience,
while the agent registry propagates the MCP audience for MCP calls. Admission, demo restrictions and
lifecycle locks use the same operation path.

## Operation results

An operation returns `{ output, changes? }`. It runs once through `ScriptCalls`, with no workflow,
journal, or workflow reference. Admission pins the decoded principal in the operation's idempotency
record.

When `changes` is non-empty, `OperationsService` commits it through `ChangeSets.commit` as a script writer under the
operation's execution ID, with `api` or `integration` causation, initiator, and integration
attribution, so retries derive the same entity and event IDs. An invocation answers `PluginInvokeResult`
(`{ result, committed }`) to HTTP and agent tools alike. A keyed invocation records it inside the commit
transaction through `keyedReceipt`, after taking the key's lock, so a retry after commit returns it and
a concurrent retry commits nothing. Without changes, it is recorded after the run.

## Operation failures

`OperationsService` distinguishes a refusal from a crash. A script error whose boundary reason is
`operation-rejected` becomes HTTP 422 `PluginOperationRejected`, whose reason is the script's local
message stamped with the plugin's namespace. A boundary reason of `changes-conflict`, the stale
baseline an operation found while reading, becomes HTTP 409 `PluginConflictError` with its conflict
code, as a stale commit does. HTTP, page and agent-tool invocations, including idempotent background
submissions, share this dispatch. Every other sandbox failure remains HTTP 502
`PluginInvocationError` with `runtime-failed`, because proxies may replace 502 bodies and the client
treats them as transport failures.

Commit failures of returned changes map the same way: a policy rejection becomes 422
`PluginOperationRejected` with the policy's reason, a failure whose code is a `CommitConflictCode`
becomes 409 `PluginConflictError` with `changes-conflict` and that code, and any other invalid change
set is a plugin defect, reported as 502 `runtime-failed`.

## Message catalogs

Ingestion validates an archive's compiled catalogs: an `en` catalog is required, and every manifest
text key must name an `en` message whose arguments are exactly the ones the manifest binds (none for
plain display text). Catalogs count toward the revision content hash and
are stored per revision and locale in `plugin_revision_catalog`. Definition names and descriptions are
stored as messages stamped with the plugin ID as namespace; `plugin_revision` keeps the manifest's
local name and description, which RyotQL stamps when it reads them. Definition property schemas are
stamped the same way; revision-level schemas (configuration, user settings, provider search options)
keep their manifest text and are stamped by the recipes and resolver that serve them.

`GET /plugins/messages/:locale` returns exactly that locale's catalogs for the caller's listed plugins
at the active revisions of one catalog snapshot, without fallbacks. Inspection returns the archive's
catalogs limited to manifest text keys. `PluginMessageCatalogSourceLive` implements the platform
`MessageCatalogSource`, so `MessageRegistry` renders plugin messages from the active revision's
catalogs: in English for models, and in the recipient's locale for notifications. Messages of
inactive or removed plugins render `message.unavailable`.

## Module surface

Other modules reach plugins through the public files listed for `backend-plugins` in `.fallowrc.json`, never through its repositories. Shared transactions use narrow ports: `PluginIngestionFence` takes the shared ingestion lock, `PluginHomeSavedViewReferences` clears deleted home views, `PluginUserSettingsReader` and `PluginUserSettingsWriter` read and write installation settings, and `PluginInstallationInitialization` completes account provisioning.

## User plugin state

`user_plugin` stores each user's resolved installations: listing, definition effectiveness,
executability, and the configuration revision they run with. The `user_plugin_resolved` view is the
rule. Statement triggers on `plugin_installation`, `plugin`, and `plugin_config_revision` refresh the
affected rows through `ryot_refresh_user_plugin`, and deletes cascade, so every writer, including
backup restore and one-time migrations, is observed. Boot refreshes and analyzes every row, which
repairs stored rows when a release changes the rule or a schema migration, which runs without the
triggers, changes their inputs. Account disablement is not stored; readers join
`"user"`.
Listed plugins include hidden and installing installations, but exclude incompatible ones.

A refresh sees its own transaction's writes and those other transactions committed before it ran,
not their uncommitted ones, so writers that change different inputs of one installation never run
concurrently: installation writers hold the user's ingestion key exclusively, or the shared key
while changing only the installation rows they update; system package writers hold the global key
exclusively, and private package writers their owner's key. A new writer of these tables follows the
same locking.

Catalog operations resolve one `listPluginsAvailableToUser` snapshot and thread it through multi-row
work rather than rereading different catalog states. `listOperationsAvailableToUser` combines one
executable snapshot with a batched operation-script metadata read at its pinned revision IDs for the
agent tool registry. `PluginRuntimeResolver` combines that snapshot with each active revision's
decoded manifest sections, which it keeps per process by revision ID in bounded caches (256 revisions
each) because revision rows and their scripts never change. Executable lookups load only workflows,
operations, dependencies, name, and script hashes; listings additionally load the client section and
artifact imports. Catalog changes publish a transactional
`pg_notify` that clients use to refetch.

## Client catalog

The client catalog is the `plugin-client-catalog` recipe: small per-user installation rows, each
naming its active revision's content hash, plus the user's catalog version. A revision's large
client data (entity routes and presentations, assistant starters) is served by
`GET /plugins/revisions/:pluginId/:contentHash/:clientBuild` with
`private, max-age=31536000, immutable`, to users who can see the plugin: system plugins, or private
plugins they own. Like the message catalogs, it is an HTTP read rather than catalog rows because it
is immutable per-revision content, not per-user state, so a URL can cache it. The server ignores
`clientBuild`; it scopes each cached body to the client build whose decoder accepted it, so a
release that reshapes the payload never meets an old cached body. Clients fetch it once per server,
plugin, and content hash.

`GET /plugins/events` opens with `connected`, whose data is `{ version }`; `catalog-invalidated`
follows each committed catalog change, including a completed backup restore. The version is an MD5
over the user's `user_plugin`, `plugin_installation`, `saved_view`, and `saved_view_override` rows,
which hold the catalog's per-user inputs; RyotQL exposes the same expression as
`user.pluginCatalogVersion`. The hub registers a stream before reading its version, so a change
committed during the read is still delivered. A client refetches on `connected` only when the
version differs from the one its catalog was read with.

## Catalog views

The `user_*` views (`user_entity_schema`, `user_event_schema`, `user_relationship_schema`,
`user_signal_schema`, `user_saved_view_effective`, `user_calendar_source_effective`,
`user_import_source`, `user_integration_provider`, `user_sandbox_provider`, and
`user_sandbox_provider_operation`) hold every user's effective catalog rows. Kernel definitions apply
to every user, including disabled accounts; a plugin's definitions apply to the users who list it,
from its active revision; executable declarations need an executable installation. Every user also
gets the kernel `data-json` import source and integration provider. The views embed kernel constants
and depend on table columns, so schema migrations run without them and the triggers above, and boot
recreates them afterwards. `DefinitionCatalog` resolves the same definition rules in memory for
TypeScript readers; `definitions/catalog.test.ts` keeps the two equal. Import sources, integration
providers, and sandbox providers have no in-memory rule, and only the view computes built-in saved-view
identities and revisions: readers of those query the views. `SourceCatalog` (`catalog/sources.ts`)
reads both ingestion views into one entry type, a source with the capability it declares: `upload`
for an import source, `webhook`, `sync` or `push` for a sink, yank or push integration provider.

## Server builds

`PluginSourceBuilder.build({ tree, ryotRelease, owner, lane })` (`builds/builder.ts`) runs the
`@ryot-io/plugin-build` pipeline over a source tree and returns the `PluginArchivePackage` that
the cache of an archive `ryot plugin build --cache` wrote from the same tree holds, byte for byte,
with the build's warnings. It provides the pipeline's ports so no authored code runs in the server process:

- `builds/backend-compiler.ts` compiles the backend and manifest modules in the plugin package
  compiler worker pool (`makePluginPackageCompilerSupervisor`), whose waiting queue is bounded.
- `builds/client-compiler.ts` owns `ClientPluginCompiler`, the client compiler worker pool page
  authoring also uses, and compiles the plugin client on it.
- `builds/declaration-runner.ts` declares `manifest/plugin.ts` and each script entry in its own
  sequential sandbox run in declaration mode, as a `plugin-build` subject for the `owner` user on
  `lane`. A failed script run becomes a `declare` diagnostic at the author's file, line and column;
  the manifest module has no source map, so its diagnostic names only `manifest/plugin.ts`.

A failing source fails with `PluginBuildFailure`, whose bounded diagnostics are the `build-failed`
reason's. A compiler worker or sandbox that cannot run a step, including a platform failure, a
timeout, or a full package compiler queue, fails with `PluginBuildUnavailable`.

### Rebuilds after an upgrade

Every start queues one keyed `plugin-revision-rebuild` job (`builds/rebuild-queue.ts`, handler and
boot dispatcher in `builds/rebuild-job.ts`). Its handler runs
`PluginInstallationService.rebuildStalePrivatePlugins`: `listStaleBuiltPrivatePlugins` pages through
active private plugins whose `built_release` is not `ServerRelease` (NULL counts as stale) and whose
`rebuild_failed_release` is not it either, skipping accounts being retired and turned-off
(`incompatible`) installations. A plugin this release can't run (`ryot-upgrade-required`,
`rebuild-required`) is left alone. Each other one is built from its active revision's stored source
with `ServerRelease`, on the background lane as its owner, outside any transaction, and committed
through the package update path fenced on the content hash read before the build, so a plugin that
changed meanwhile answers `source-revision-stale` and is skipped.

A build failure, or any refusal of the rebuilt package by the update path, is logged with its
diagnostics or reason and recorded as `rebuild_failed_release` under the owner's ingestion lock; the
plugin keeps its revision, and later starts of the same release don't retry it. Persisting any
revision clears the column. `source-revision-stale`, a plugin that is gone, `PluginBuildUnavailable`
and database failures are only logged, and the pass continues; when any plugin met an unavailable
builder, the job fails once after the pass so the queue retries it. Turning a plugin back on and
restoring a backup queue the job again when the plugin's `built_release` is not `ServerRelease`. The
`plugin` catalog's computed `needsUpdate` field (`pluginNeedsUpdate`) is true while
`rebuild_failed_release` is set and no rebuild job is queued or running, which the plugin settings
panel shows.

## Plugin artifacts and revision identity

Archives contain the plugin's source tree and, optionally, the build cached from it: a manifest,
compiled backend JavaScript artifacts, and optional compiled client assets. System plugin discovery
requires the cache and rejects an archive without one as `cache-invalid`, so production boot needs
no compiler workers; ingestion validates its structure and artifact hashes, which establish internal
consistency only. Private plugins always build from source on the server (see Private
installation), so their archives' caches are never used.

Each revision references its source tree by hash: `plugin_source` holds one row per hash and
`plugin_source_file` its files, shared by every revision built from the same tree. A revision's
`contentHash` fingerprints the source hash, the manifest, catalogs, every stored script's slug,
entry, format, JavaScript, and stored metadata, and exact compiled client content, so ingestion that
would store different script rows always creates a new revision. It identifies package content, not
proof that the artifacts were built from that source. `plugin.built_release` records the release
whose build the plugin's latest persisted revision holds (see Rebuilds after an upgrade).

`metadata.packageId` is the immutable authored `publisher/name` ID. Persisted local plugin IDs identify scope and
owner; installation IDs identify per-user lifecycle and settings. Display names are metadata and
may change without changing either identity. Revisions are immutable and keyed by their content
hash, not their version label.

System activation quarantines private installations claiming its exact package ID under the
ingestion lock. Their records, configuration, references, and data remain intact. Quarantine records
`package-identity-conflict`; removing the system package does not recover them automatically.
Explicit re-enable checks the retained revision from its stored artifacts and validates its
configuration, declarations, and dependencies before clearing quarantine. Package updates validate the build of the submitted archive
and its compatibility with the retained revision. Normal compatible upgrades do not drain admitted work.

`ScriptGarbageCollector` removes unreferenced scripts, inactive plugins, revision artifacts of
uninstalled installations, and sources no revision references. Persisting a revision locks the
source it reuses, and the collector skips locked sources. Uninstalled installations use the automation retry window in elapsed
24-hour days, independent of the database session timezone. Live workflow references and retained
automation artifacts still prevent removal.

## Release compatibility

Every archive manifest records `ryotRelease`, the Ryot release that built it, and that is the only
compatibility marker: Ryot runs an archive built with its own major and the same or an earlier
release (`versionCompatibility` in `@ryot-io/contract/modules/system/version`). `ServerRelease`
(`platform/build-info`) is the release compared against: `RYOT_VERSION`, the version the system
configuration reports. Servers started from a checkout (`apps/server/dev.ts`, the e2e harness) run
as `WORKSPACE_VERSION`, so they accept the archives built there. Tests provide another value with
`Effect.provideService`.

- Inspection, private install and update read uploads with that release, so an incompatible archive
  answers HTTP 400 `PluginRequestError` with `ryot-upgrade-required` (naming the release it needs) or
  `rebuild-required` instead of an invalid archive.
- System plugin discovery reads `SERVER_PLUGINS_SYSTEM_DIR` with `WORKSPACE_VERSION`: the archives
  there ship with the server, built in the same checkout, so they always match it, whatever release
  the server reports.
- A revision stores, hashes and exports its manifest as the archive recorded it
  (`NormalizedPlugin.recordedManifest`, `listCompiledPackageArtifacts().recordedManifest`); the
  upgraded manifest is for use in memory only. `upgradePluginManifest` runs once per decode boundary,
  always on a recorded manifest (the archive reader, retained reads, `decodePluginManifest`), and
  `normalizePluginSource` takes the manifest its caller decoded together with the recorded source.
- Retained revisions decode their stored manifest with `upgradePluginManifest`. Bulk reads never
  fail because of one that no longer decodes: `listPrivateForUser` leaves it out (it can't run, and
  the boot check turns it off) and `listUnreadablePrivateForUser` returns it. Backup export refuses
  with the `plugin-unreadable` run failure instead of exporting the account without it. Update and
  uninstall resolve their target with `findPrivateTargetForUser`, which returns the plugin's identity
  without its manifest, so a rebuilt archive can replace an unreadable revision, without the
  additive-evolution and removed-declaration checks that need the previous manifest, and the plugin
  can be uninstalled. Reads that need the manifest fail with the typed
  `PluginRevisionIncompatibleError`, never `DbError`, which routes answer as `PluginRequestError`
  reasons, or `installation-not-ready` where an endpoint declares no request error.
- Reads of a retained revision that decodes don't check its release: the server's release changes
  only with a restart, so boot (`reconcileSystemInstallations`) checks the active revision of every
  private plugin once and marks the installations it can't run `incompatible` with the reason
  `rebuild-required` or `ryot-upgrade-required`. It does not retire their ingestion; their scripts
  stop running because the installation is no longer executable. Turning the plugin back on runs
  retained recovery, which checks the release again, and updating it with a compatible archive also
  clears the reason.

## Network access and reserved publishers

`httpOrigins` lists the origins a plugin's scripts may call, and `server-url` fields of its
configuration, integration provider settings and import inputs name the servers people enter
(`pluginNetworkAccess` in `@ryot-io/contract/modules/plugins/manifest`). Manifest validation requires
every rate-limited origin and OAuth token endpoint to be listed, so the list is the plugin's whole
outbound surface. Reference validation refuses a `*.` entry whose remaining domain is a public
suffix (by the public suffix list, private domains included); enforcement is described in the
[scripts README](../scripts/README.md#http-origins). Inspection returns the listed origins and
whether the plugin contacts servers people enter, which the install and update review shows.

Private plugins may not use the publishers `ryot`, `ryot-io`, `official`, `system`, `kernel`, `core`
or `admin`, nor the package ID of an active system plugin (`reserved-system-identity`).

## Private installation

Private installs, package updates, pushes, and `POST /plugins/inspect` build the package with
`PluginSourceBuilder` on the interactive lane as the owner. Uploads read the archive with
`ServerRelease` and `ignoreCache`, so its cache is never read, and `ryot-upgrade-required` and
`rebuild-required` answer before any build, which uses that release. Retained recovery builds
nothing: it re-checks the active revision from its stored artifacts
(`listCompiledPackageArtifacts`) and answers `source-revision-stale` unless they reproduce the
revision's content hash. A failing build answers `build-failed` with its diagnostics; a compiler worker or sandbox that cannot run
answers `build-unavailable`. Migrations, which never install private plugins, compose a builder that
always answers `build-unavailable`.

The built packages share one candidate validation: manifest policy, script entries, effective
definitions, references, additive schema evolution against an update target, and executable scripts. Inspect also checks dependencies and
returns the manifest summary without persisting anything. It reads the temporary upload without
claiming it, so the same token can then install or update; install, update and push claim and delete it.

`POST /plugins/push`, which `ryot plugin push` calls, reads the content hashes of the caller's private
plugins, builds the upload once, and then takes the install path with an empty `config` when the
caller has no active private plugin with the package's ID, or otherwise the update path fenced on
that plugin's content hash from before the build, so a plugin changed meanwhile answers
`source-revision-stale`. A new package whose
configuration requires values therefore fails like such an install, with `validation-failed`; an
update keeps the stored configuration. Pushing an unchanged source reuses its revision. The result
names the installation, the plugin and the content hash of the revision it now runs.

A submitted `config` replaces the stored configuration. Omitted secrets keep their stored values, and
omitted non-secret fields fall back to schema defaults. Package updates without `config` revalidate
the stored configuration against the new schema.

`isInitialized` records successful installation bootstrap separately from availability and visibility.
Quarantine and ordinary revision changes preserve it. Explicit recovery of a completed installation
does not reseed it; incomplete recovery uses a fresh private activation token and the existing
installation job. Guarded lifecycle completion sets readiness and initialization together.

A bootstrap entry that declares entities runs no script. The user bootstrap and the installation job
hand it to the `PluginBootstrapEntities` port. The provisioning Layer binds the user bootstrap
dispatcher to the entity service; boot binds the port for job handlers. It ensures
the entities with kernel authority, under an execution ID keyed by the installation and entry, dated
at the installation's creation so a retry derives the same entities. The after-hook runs its writes
plan are queued as jobs in the same transaction.

## System plugin synchronization

`PluginIngestionService` owns system plugin ingestion and environment configuration
resolution. Interactive installation resolves the installed plugin's environment
configuration in its ingestion transaction.

Boot uses `synchronizeSystemPlugins` to ingest all bundled sources with environment
resolution deferred. After ingestion completes, the service takes the ingestion lock
and resolves environment configuration once for every active system plugin. This bulk
pass includes plugins that are active but are not bundled by the current server build.

Callers must not add a separate boot-time environment resolution pass.

System config uses `RYOT_PLUGIN__<PUBLISHER>__<NAME>__<NORMALIZED_KEY>`, with package ID segments uppercased and `-` replaced by `_`.
Private config never reads environment values. The persisted catalog is authoritative and ingestion
is serialized.

Boot resolution sets `plugin.environment_config_revision_id` under the ingestion lock. Installation configuration pointer
activation uses the same ingestion lock. Retained executions use exact revision/configuration pins,
not current environment values. Automation hooks use stable plugin ID and authored hook slug;
scripts resolve by immutable revision ID, script slug, and content hash.

Ingestion readiness uses configured-key metadata from the exact revision and configuration owner,
without decrypting values. It checks availability, not ciphertext authentication. Startup validates
retained encryption-key references; execution configuration reads still authenticate ciphertext.
Configuration is capped at `PLUGIN_CONFIG_MAX_BYTES` (64 KiB of JSON) when saved or resolved for an
installation, and sandbox reads fail when the resolved configuration exceeds it.

## User preferences

`userSettingsSchema` declares non-secret per-user preferences. `plugin_installation.user_settings`
stores explicit choices, while schema defaults supply missing values. `PluginUserSettingsWriter` owns
every write: it validates against the active persisted schema, caps the stored document at
`PLUGIN_USER_SETTINGS_MAX_BYTES` (64 KiB), locks asset references, and invalidates the user's catalog after commit. Installation-owned saves and
resets replace the document under the exclusive ingestion lock. A returned settings patch merges
top-level keys under the shared ingestion lock and the user write lock, after admitting the
subject's account. It resolves the installation from the plugin and execution user,
accepts only keys in the pinned revision's schema, and rejects uninstalled, inactive, or incompatible
installations at write time. Each patch invalidates the catalog. RyotQL exposes stored choices to the kernel preferences UI. Sandbox reads resolve the
execution user and plugin identity, applying the pinned revision's schema and defaults, and fail when
the resolved document exceeds the same limit, which bounds the read's result. These
preferences remain separate from encrypted configuration revisions and their redacted client
projections.

## Ingestion retirement

Uninstall commits an installation admission fence under the user write lock, then delegates
ingestion interruption, reconciliation, and payload/pin cleanup to the imports owner outside
the transaction. Only after cleanup does it tombstone the installation and record the uninstall
receipt. Retrying an interrupted uninstall retains the same fence and cleanup owners.

## Declared queries

`manifest.queries` is an optional record of `{ description, document }`, where `document` is an
authored, parameterized `PluginRyotQLDocument` whose parameter labels are manifest text, checked at
installation like other manifest text. Operation metadata is independent and retains its existing
shape. Ingestion validates all query branches and catalog-dependent controls against the effective
system/private definition set. A definition set is validated once, in the transaction that produces it:
kernel definition replacement at startup, a changed system package, uninstall, and installation changes.
An unchanged system package is not revalidated. The immutable `plugin_revision.queries` section is the runtime read
source; execution does not load the cold manifest. Readers resolve a declaration with
`resolvePluginDocument`, which stamps its labels with the plugin's namespace and binds `self`
references. User calls require the exact available installation;
pinned system scripts resolve their own declared queries at the retained revision.

`validateDefinitionSet` from `@ryot-io/definitions/definition-set`, with `kernelDefinitionSource()`
from `@ryot-io/definitions/kernel-definitions` and the complete available plugin set
`[{ id, manifest, scope }]`, is the definition validator. Scope defaults to `system`. It checks every
authored branch, resolves owners against that set, rejects unavailable or wrong-scope owners, checks
controls independently, and builds the definition snapshot. Invalid declarations throw.
`ryot plugin build` runs the same definition validator over the plugin and its declared dependency
closure; ingestion still validates every archive.

System package ingestion runs its CPU-heavy checks in `PluginValidationWorker`, a pool of one
`@ryot-io/compiler-worker` process (`packages/plugin-validation-worker.ts`) speaking
`packages/validation-worker-protocol.ts`. An ingestion leases the worker before it takes the ingestion
lock, so a lock holder never waits for it, and runs two jobs on it:

- `checkSource` runs `checkPluginSource`: catalogs, integration and import schemas, compiled script
  matching, encoding and output audits, the client artifact and the content hash.
- `validateDefinitionSet` validates the active system definition set inside the ingestion transaction,
  answering `{ valid: true }` or `{ valid: false, issue }`.

The manifest decode, `validateSystemPluginDeployment` and each package's manifest references stay in
process and run first, so their errors are reported first. Boot's kernel definition replacement runs
through `validateActiveSystemPlugins`. User installations validate in process
(`normalizePluginSource`, `buildValidatedDefinitionSnapshot`): their scoped checks are shorter than a
worker round trip and would serialize concurrent installs behind one process.

A failed check keeps its `PluginValidationError`, as do CPU time and memory over the worker limits. A
worker that cannot start, exits, times out or answers invalidly fails with `CompilerWorkerUnavailable`,
which ingestion raises as a defect so its transaction rolls back. The worker exits when its lease
ends: its peak memory is parse garbage that Bun barely returns, for work that runs only at boot and on
rare administrative installs.

Service integration tests use `RyotQLService.layer`, `isolatedDatabaseLayer`, and
`makeAppConfigLayer` from the explicit `modules/ryotql/service`, `testing/isolated-database`, and
`testing/effect` package entry points. Seed through the exported `platform/db/session` and
`schema/tables/combined` modules; fixtures must include the actual installation/revision authority.

`OperationsService.invokeTrusted({ userId, ...command })` is an internal user-operation entrypoint
for persisted server work. It reloads account authorization through `AuthService.resolveTrustedAccount`
and shares HTTP invocation's admission, runtime pins, validation, lifecycle hooks and replay. It
cannot dispatch integration-auth operations or carry page-frame authority. Registry source pins
add installation, revision and configuration constraints checked under the ingestion fence.
