# Plugins

Plugins own package and installation state; `definitions` exposes their declarations and `scripts`
executes their code.

| Directory        | Owns                                                                          |
| ---------------- | ----------------------------------------------------------------------------- |
| `packages/`      | Archive validation, ingestion, system package sync, and immutable revisions   |
| `authority/`     | What a revision may do, and what a candidate adds to the active revision      |
| `builds/`        | Server builds of plugin source trees                                          |
| `installations/` | Per-user installation lifecycle and availability                              |
| `configuration/` | Encrypted execution configuration and its revisions                           |
| `preferences/`   | Non-secret per-user settings                                                  |
| `catalog/`       | Resolved availability, readiness, rate-limit policy, and catalog invalidation |
| `operations/`    | Product-facing plugin operation entrypoints                                   |
| `drafts/`        | Each private plugin's draft source tree and its last build                    |
| `sources/`       | Exported source archives and the sources of plugins others depend on          |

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
at the active revisions of one catalog snapshot, without fallbacks. An inspection's review returns the
archive's catalogs limited to manifest text keys. `PluginMessageCatalogSourceLive` implements the platform
`MessageCatalogSource`, so `MessageRegistry` renders plugin messages from the active revision's
catalogs: in English for models, and in the recipient's locale for notifications. Messages of
inactive or removed plugins render `message.unavailable`.

## Module surface

Other modules reach plugins through the public files listed for `backend-plugins` in `.fallowrc.json`, never through its repositories. Shared transactions use narrow ports: `PluginIngestionFence` takes the shared ingestion lock, `PluginUserSettingsReader` and `PluginUserSettingsWriter` read and write installation settings, and `PluginInstallationInitialization` completes account provisioning.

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
client data (entity routes and presentations, assistant starters, and whether a client route
registers `/`) is served by
`GET /plugins/revisions/:pluginId/:contentHash/:clientBuild` with
`private, max-age=31536000, immutable`, to users who can see the plugin: system plugins, or private
plugins they own. Like the message catalogs, it is an HTTP read rather than catalog rows because it
is immutable per-revision content, not per-user state, so a URL can cache it. The server ignores
`clientBuild`; it scopes each cached body to the client build whose decoder accepted it, so a
release that reshapes the payload never meets an old cached body. Clients fetch it once per server,
plugin, and content hash.

`GET /plugins/events` opens with `connected`, whose data is `{ version }`; `catalog-invalidated`
follows each committed catalog change, including a completed backup restore. The version is an MD5
over the user's `user_plugin` and `plugin_installation` rows,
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
with the build's warnings and the active source hash each dependency reference resolved to. It provides the pipeline's ports so no authored code runs in the server process:

- `builds/backend-compiler.ts` compiles the backend and manifest modules in the plugin package
  compiler worker pool (`makePluginPackageCompilerSupervisor`), whose waiting queue is bounded.
- `builds/client-compiler.ts` owns `ClientPluginCompiler`, the client compiler worker pool, and
  compiles the plugin client on it.
- `builds/declaration-runner.ts` declares `manifest/plugin.ts` and each script entry in its own
  sequential sandbox run in declaration mode, as a `plugin-build` subject for the `owner` user on
  `lane`. A failed script run becomes a `declare` diagnostic at the author's file, line and column;
  the manifest module has no source map, so its diagnostic names only `manifest/plugin.ts`.
- `builds/builder.ts` resolves each dependency reference with `PluginSources.dependency` for the
  `owner`, so every build path (workspace, install, push, rebuild and restore) types client imports
  against the active source of the system plugin or the owner's own private plugin each alias names
  (see [Dependency typing](#dependency-typing)). An alias that resolves to neither, such as another
  user's private plugin, fails the build with a `dependency-unavailable` diagnostic that names only
  the alias and its reference.

A failing source fails with `PluginBuildFailure`, whose bounded diagnostics are the `build-failed`
reason's. A compiler worker or sandbox that cannot run a step, including a platform failure, a
timeout, or a full package compiler queue, fails with `PluginBuildUnavailable`.

### Rebuilds after an upgrade

Every start queues one keyed `plugin-revision-rebuild` job (`builds/rebuild-queue.ts`, handler and
boot dispatcher in `builds/rebuild-job.ts`). Its handler runs
`PluginInstallationService.rebuildStalePrivatePlugins`: `listStaleBuiltPrivatePlugins` pages through
active private plugins whose `built_release` is not `ServerRelease` (NULL counts as stale) and whose
`rebuild_failed_release` is not it either, skipping accounts being retired, turned-off
(`incompatible`) installations, and plugins with a pending activation. A plugin this release can't
run (`ryot-upgrade-required`, `rebuild-required`) is left alone. Each other one is built from its
active revision's stored source with `ServerRelease`, on the background lane as its owner, outside
any transaction, and committed through the package update path fenced on the content hash read
before the build, so a plugin that changed meanwhile answers `source-revision-stale` and is skipped.
The update reviews the rebuilt candidate as an unattended `rebuild` activation (see
[Activation approval](#activation-approval)): one that grows the plugin's authority or affects stored
rows waits as a pending activation, which is not a failure, and the plugin keeps its revision.

A build failure, or any refusal of the rebuilt package by the update path, is logged with its
diagnostics or reason and recorded as `rebuild_failed_release` under the owner's ingestion lock; the
plugin keeps its revision, and later starts of the same release don't retry it. Declining a pending
`rebuild` activation records it the same way. Activating any revision clears the column.
`source-revision-stale`, a plugin that is gone, `PluginBuildUnavailable` and database failures are
only logged, and the pass continues; when any plugin met an unavailable builder, the job fails once
after the pass so the queue retries it. Turning a plugin back on, restoring a backup, approving a
pending activation, and declining one that is not a rebuild queue the job again when the plugin's
`built_release` is then not `ServerRelease`. The
`plugin` catalog's computed `needsUpdate` field (`pluginNeedsUpdate`) is true while
`rebuild_failed_release` is set and no rebuild job is queued or running, or while a hook target or
fold of the active revision names a schema or entity property that its dependency's active revision
no longer declares, which leaves that fold dormant (see
[folds](../derived-values/README.md#revisions-and-replays)); the plugin settings panel shows it. A
dependency that is hidden, uninstalled or inactive counts toward none of this.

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
whose build the plugin's active revision holds (see Rebuilds after an upgrade).

Storing a revision and activating it are separate steps. `persistRevision` stores the revision, its
scripts, definitions, catalogs and source, and rows for provider slugs the plugin has not declared
before; a plugin it creates is `pending`, with no active revision, so it lists, resolves and runs
nothing. `activateRevision` points the plugin at the revision, marks it `active`, records its
`built_release` and, the first time, the revision's `activated_at` (the one update the immutability
trigger allows), clears `rebuild_failed_release`, rotates the activation token of an inactive
plugin, keeps the environment configuration only when the revision is unchanged, and applies the
revision's provider names and information. Definitions, scripts and providers take effect only
through the active revision. `PluginIngestionLock` pairs them as `stageUserPlugin` and
`activateUserPlugin`; installs, package updates, pushes and rebuilds stage and then activate or
leave the revision pending (see [Activation approval](#activation-approval)). System ingestion and
backup restore use `persist`, which does both.

`plugin_pending_activation` holds at most one candidate revision per plugin waiting to be activated,
with the revision it was reviewed against and the review; replacing it increments
`reviewRevision`. Uninstalling deletes it, and backups do not carry it.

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
uninstalled installations, and sources no revision references. It deletes a revision, with its
scripts, definitions and catalogs, only when it was never activated and no plugin's active revision,
pending activation, workspace build, installation configuration, script run or workflow uses it, so
declined candidates and superseded draft builds go away. A pending activation keeps its plugin and
its revision's scripts; a workspace keeps its plugin and its built revision's scripts. Persisting a revision locks the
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
[scripts README](../scripts/README.md#http-origins). The install and update review lists new
origins and entered-server fields as authority changes (see [Authority](#authority)).

Private plugins may not use the publishers `ryot`, `ryot-io`, `official`, `system`, `kernel`, `core`
or `admin`, nor the package ID of an active system plugin (`reserved-system-identity`).

### Account publisher

`user.plugin_publisher` is the publisher of the package IDs a user authors, a package ID segment, and
`PluginPublishers` (`publishers/service.ts`) owns it under the user's ingestion lock. Reserved
publishers are the ones above plus the publishers of every system plugin row, queried, never listed.

- `claim` returns it, first storing the slug of the account name, or `user-` and eight hex digits of
  the user ID's SHA-256 when that slug is empty or reserved. A stored publisher that has become
  reserved answers `publisher-reserved`.
- A push checks the pushed package ID inside its activation transaction: another publisher answers
  `publisher-mismatch` (409) naming the account's, and a user without one adopts it unless it is
  reserved (`publisher-reserved`). Archive installs and updates are not checked.
- RyotQL's kernel-only `user.pluginPublisher` and `user.canChangePluginPublisher` fields, read
  through `pluginPublisherRecipe`, show the publisher and whether `PUT /plugins/publisher` would
  still accept another one.
- `PUT /plugins/publisher` sets it from a first-party app only (`PluginFirstPartyAppRequired`
  otherwise), refuses reserved publishers, and answers `publisher-locked` while the user has a
  private plugin under the current publisher that is not `inactive`, unless the publisher is
  unchanged. Installed plugins of other publishers never lock it.
- Backups carry it in `profile.json`, and restore writes it back with the profile, except a reserved
  one, which it leaves unset.

## Authority

`pluginAuthority` projects a revision's manifest, its scripts' capabilities and its client
artifact's imports into canonical sorted sets: outbound origins, entered-server fields and OAuth
providers; schedules; reactions (hook stages and targets, fold inputs); operations and membership
joins with their target entity schema; entity, event, relationship and signal schema slugs; providers, import sources, integration
providers with their lot, and bootstrap entries; dependencies and imported exports; and host
and client capabilities. A client declaration lets the plugin request access. Activation never
grants access on a device. `authorityGrowth` lists, as `PluginAuthorityChange`s named by manifest text, what a
candidate has that the base lacks. A reaction on kernel schemas is named by the kernel's definition
text; one on a dependency's schemas names that dependency, its schema kind and operation, so one
change covers every schema of that kind. A base wildcard origin covers the concrete origins it allows.
Every added operation counts, as does an operation whose `auth` changes; a schema property, a hook
slug, or screens, queries and saved views never count. The base is recomputed from the active revision with the current code, so nothing is stored;
a first installation or an active revision this release cannot read is an empty base.

`diffSchemaEvolution` classifies how a candidate changes the active revision's schemas. It refuses
what no activation can apply: a changed package ID, schema rules or unknown-key policy, merge
identity, relationship endpoints or provider root; a required property without a default, whether
added, made required, or changed so that stored values would be removed, leaving rows that fail
validation; a nested required property; and a change to a property with dynamic choices, whose
stored values can't be checked. The other changes become impacts on stored rows: a
removed entity, event or relationship schema deletes its rows (an event schema leaves with its
entity schema), a removed signal schema its subscriptions; a removed property is stripped; a changed
type, narrowed enum or other changed property removes the values that no longer validate; a new
required property with a default, or a required property with a default whose values are removed,
is backfilled; and a user settings change drops the stored values of changed or removed settings
that no longer validate, keeping unchanged settings as stored. Signal properties have no stored rows. System ingestion and
restores keep `validateAdditiveSchemaEvolution`, which refuses every non-additive change.

`PluginRepository.countDataImpact` counts the owner's affected rows: removals and stripped
properties in SQL, changed values by decoding each stored value against the candidate's property,
and backfills as rows without a value plus the values removed from that property. Counting stops
once the total passes `PLUGIN_DATA_IMPACT_LIMIT` (50,000); a larger impact, or more impact entries
than a review holds, answers `data-impact-too-large`. Impacts that affect no row are left out.
Removing a type also counts the rows that leave or change with its rows: events logged on its items,
links from other types, collection memberships, and event references that are cleared. When any of
those belongs to another plugin, or to the kernel other than a collection membership, the candidate
answers `data-used-by-other-plugins`.

Inspection's `review` holds the candidate's metadata, catalogs, changes against the active revision
of the selected installation, and data impact. Reinstalling over an uninstalled plugin is
reviewed against that plugin's last revision, as an update. A removed type or property is named with the active
revision's manifest text, which `baseCatalogs` carries limited to those keys.

## Private installation

Private installs, package updates, pushes, and `POST /plugins/inspect` build the package with
`PluginSourceBuilder` on the interactive lane as the owner. Uploads read the archive with
`ServerRelease` and `ignoreCache`, so its cache is never read, and `ryot-upgrade-required` and
`rebuild-required` answer before any build, which uses that release. Inspect keeps its build beside
the temporary upload (`UploadIntentsService.storeTemporaryDerivative`) as an archive with that
cache, written by the server only, keyed by the release and each dependency's resolved source hash.
The install, update or push that claims the token reuses it while the release matches and every
dependency still resolves to the same source for the owner, and otherwise rebuilds; an unreadable or
unkept build also rebuilds. The kept build goes with the upload when it is claimed or expires. Retained recovery builds
nothing: it re-checks the active revision from its stored artifacts
(`listCompiledPackageArtifacts`) and answers `source-revision-stale` unless they reproduce the
revision's content hash. A failing build answers `build-failed` with its diagnostics; a compiler worker or sandbox that cannot run
answers `build-unavailable`. Migrations, which never install private plugins, compose a builder that
always answers `build-unavailable` and activation retirements that always fail.

The built packages share one candidate validation: manifest policy, script entries, effective
definitions, references, schema evolution against an update target (refusing only what
`diffSchemaEvolution` refuses), and executable scripts. Updates and pushes repeat the schema
evolution check against the active revision inside their transaction. Every activation path checks
dependencies: each is available with the exports the candidate imports, and none leads back to it
(`findDependencyCycle`, which `validateSystemPluginDeployment`, page composition and backup restore
share; restore refuses an archive whose private plugins and the active system plugins form a cycle). Inspect also checks dependencies and
returns the manifest summary and an activation review (see [Authority](#authority)) without persisting anything. It reads the temporary upload without
claiming it, so the same token can then install or update; install, update and push claim and delete it,
reusing the build inspect kept when it is still current.

`POST /plugins/push`, which `ryot plugin push` calls, reads the content hashes of the caller's private
plugins, builds the upload once, and then takes the install path with an empty `config` when the
caller has no active private plugin with the package's ID, or otherwise the update path fenced on
that plugin's content hash from before the build, so a plugin changed meanwhile answers
`source-revision-stale`. A new package whose
configuration requires values therefore fails like such an install, with `validation-failed`; an
update keeps the stored configuration. Pushing an unchanged source reuses its revision. The result
names the plugin and the content hash of the candidate, and either the installation it now runs as
or that it waits for approval.

Each install, package update and push activates its candidate or leaves it pending as
[Activation approval](#activation-approval) describes.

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

## Sharing and sources

Plugins move between accounts and servers as source archives, and extend each other through
dependencies. `PluginSources` (`sources/service.ts`) reads the stored sources behind both.

### Export

Export writes any stored revision of the owner's own private plugin, addressed by plugin ID and
content hash, as an archive of its source and the release its manifest records, with no build
cache: a recipient's server always rebuilds it. `exportUrl` issues a ticket, valid for
`PLUGIN_EXPORT_TICKET_TTL`, and answers a URL with the ticket's expiry; the URL is the one
`POST /plugins/revisions/:pluginId/:contentHash/export-url` answers, and
`GET /plugins/revisions/:pluginId/:contentHash/export` (`pluginDownloads`, unauthenticated) serves the
archive through `exportWithTicket` while the ticket lasts; the download checks ownership again. Another user's plugin, a system plugin, a collected revision and an invalid
ticket all answer `plugin-not-found`. Export needs no entitlement, so an account whose Pro access
lapsed can still take its plugins out. The management screen exports an installation's active
revision and a draft's unactivated build, and `plugin_export` an active revision or a current draft
build (see the [agent tools README](../agent-tools/README.md)).

### Readable sources

`readable` reads, in one repeatable-read snapshot without locking, either the user's own workspace
with its draft's files, or a system plugin installed for the user with its active source. Another user's plugin
answers the same `plugin-not-found` as an unknown ID. Each comes with the `api` of its active
revision, which dependents build against: client exports, operations, declared queries, entity
types, and dependencies with the plugin ID each resolves to for the user; a workspace's `api` says
whether its draft's source differs from the active revision's, and a workspace without a readable
active revision has none. `installedSystem` lists the active system plugins installed for the user.

### Foreign publishers

Archive installs and updates don't check the publisher, and publishers are not unique across
accounts, so a user can install an archive exported under another publisher; its package ID is a
name, not proof of who wrote it. The installed plugin is the installer's own private plugin: they
export it, back it up, read it and depend on it as any of theirs. Authoring tools can't change it
(see [Drafts](#drafts)), its author's archives still update it, a push of it answers
`publisher-mismatch`, and it never locks the installer's publisher (see
[Account publisher](#account-publisher)). Setting the account publisher to the plugin's, an explicit
first-party action, declares the user its author, so they can then edit and push it; they should
only do that if they are its author. A first push adopting a publisher declares the same. Reserved identities and quarantine apply to it as to any
private plugin (see [Network access and reserved publishers](#network-access-and-reserved-publishers)
and [Plugin artifacts and revision identity](#plugin-artifacts-and-revision-identity)).

### Dependency typing

`dependency` resolves one dependency reference by package ID: a `system` reference to the active
system plugin, and a `user` one to the user's own active private plugin, including one installed
from another publisher's archive. It returns the active revision's client exports and its `client/`
and `shared/` sources, loading only those source rows (`PluginRepository.loadClientSource`);
another user's plugin never resolves. Every server build passes them to the client compiler (see
[Server builds](#server-builds)), so client imports type-check against the dependency's active
revision, never its draft. `@ryot-io/plugin-build` resolves each package once however many aliases
name it, in declaration order. A manifest declares at most 8 dependencies, and a build stages at
most 2 MiB of a dependency's TypeScript sources and generated catalog module, and 4 MiB across all
of them. A dependency over its own limit fails with `dependency-too-large` for each alias, and
resolution stops at the one that takes the total over its limit, which fails with
`dependency-too-large` too. A dependency whose message catalog doesn't compile fails with
`dependency-catalog-invalid`. Backend sources can't import
other plugins, so only client imports are typed. A build doesn't check that a dependency is ready
or visible; activation does, along with every imported client export, since the dependency can
change in between. A dependency's update neither rebuilds nor re-checks its dependents: their
imports load its current revision at runtime.

### Extension data

A dependency grants no authority over the dependency's data. An extension reads it through
`package` references to the declared dependency in its declared queries, saved views and other
manifest queries, and its scripts' RyotQL runs in the user's plugin audience. Its backend can't write
it: a change set naming a schema the extension doesn't declare fails `undeclaredSchema` (see the
[change sets README](../changes/README.md#authority)), and one pointing at another plugin's rows
fails reference validation. Its screens change the dependency's data by invoking the dependency's
public operations, which run as the dependency. Adding a dependency or importing another export is
`plugin-dependency` or `plugin-export` growth that activation asks the user to approve (see
[Authority](#authority)); which operations a screen invokes isn't projected, because operation
targets span every ready plugin.

Updating the dependency never changes the extension's data: an additive update keeps every row of
both plugins and leaves the extension's active revision as it was. While an active plugin depends on
it, an update that removes a client export or an operation answers
`referenced-definition-incompatible`, and removing an entity type that the dependent's browse fields
use fails the dependent's stored-query validation. A removal whose rows another plugin's rows depend
on answers `data-used-by-other-plugins`. Nothing else is checked: a type named only in a query's
filter makes the query return no rows, and a removed declared query or a changed property type can
make the extension show errors or nothing until it is updated, so extensions declare their own
manifest queries over the dependency's entity types.

## Drafts

`plugin_draft` holds a private plugin's draft: its fenced `draftRevision`, the `origin` of the
last write, the hash of its tree, and its last build with the revision that build staged.
`plugin_draft_file` holds the tree's files, each marked `isText` when it decodes as UTF-8.
`PluginDraftRepository` rewrites only the files a write changes and records a build only while
its draft revision is current. Installing, updating or pushing a private plugin from an archive
replaces its draft with the archive's source at the next draft revision, with origin `user`, and
records the revision it staged as the build, in the same transaction; a plugin without a workspace
gets one at draft revision 1. A rebuild for a new release leaves the draft alone; when a revision is
activated whose source is the workspace build's, such as a rebuild of it, that revision becomes the
build. Uninstalling deletes the workspace.

Restoring a backup creates each archived workspace through `PluginBackupRestore`, and a workspace
from its active source for every restored active private plugin without one, at draft revision 1
(`PluginDraftRepository.createRestored`). A draft whose source matches its plugin's active
revision records that revision as the build; any other draft queues a `plugin-workspace-build` job
(`drafts/build-queue.ts`, handled in `drafts/build-job.ts`) that runs `build` after the
restore commits and does nothing once the draft has moved on or the plugin is gone. See the
[backups README](../backups/README.md).

`PluginDraftService` (`drafts/service.ts`) edits private drafts. Its trusted callers supply
`{ userId, kind: "user" | "assistant" }`, which each write records as its origin. Every command takes the user's write lock and account admission after the ingestion
lock: shared for draft writes, exclusive for create, build and discard, which change the user's
plugins. An optional idempotency key commits the command's result with its change; reusing a key
with other input answers `validation-failed`. A missing or foreign workspace answers
`plugin-not-found`.

- `create` claims the account publisher, reserves `<publisher>/<slug>` as a `pending` plugin
  (`reserved-system-identity` for a system package ID, `already-installed` when the ID is taken), and
  stores the given tree at draft revision 1, in one transaction. The user's discarded plugin with
  that ID becomes `pending` again; an uninstalled one stays `inactive` with its last revision, which
  activating a build is reviewed against, as reinstalling its archive is.
- `createFromTemplate` creates the plugin as `create` does from a `@ryot-io/plugin-templates`
  template (`templates.ts`) rendered under `<publisher>/<slug>` in the same transaction, with the
  given name as its English `plugin.name` message quoted so it renders as written. The backend build
  embeds the templates in `drafts/templates.generated.ts`.
- `writeFiles` creates or replaces files and `editFiles` applies a change to the tree, both at
  `expectedDraftRevision`; any other revision answers `draft-revision-stale` with the current one.
  A tree that `pluginSourceTreeIssues` refuses answers `validation-failed` with `source` diagnostics.
  A replayed key returns its original draft revision.
- Foreign publishers are read-only: `writeFiles` and `editFiles` first `claim` the account
  publisher in their own transaction, since a draft write holds the ingestion lock only shared, and
  a plugin whose package ID has another publisher answers `publisher-mismatch` naming the account's.
  That refusal fails the claim's transaction, so it never sets the account publisher.
  Such a plugin, installed from someone else's archive, is extended by a plugin that depends on it.
  Its archive installs and updates still replace its draft, and rebuilds and restores still build
  it; a push of it is refused as any push of another publisher is.
- `list` returns the user's workspaces by package ID, each with its plugin's status, active and
  pending revisions, and the name of its built revision, else its active one, with that revision's
  source-locale catalog. `PluginSources.readable` (see [Readable sources](#readable-sources)) reads one
  with its files.
- `build` builds a draft revision with `PluginSourceBuilder` outside any transaction and checks the
  package as installing or updating its plugin would (`PluginInstallationService.validateDraft`),
  which also returns the build's `changes`: the authority growth over the active revision, or over
  nothing for a plugin never activated, without counting stored rows.
  Then, while the draft is still at that revision, it stages the revision with `stageUserPlugin`
  and records it as the workspace's built revision; a draft that moved meanwhile records nothing and
  answers `draft-revision-stale`. A build or validation failure with diagnostics is the build's
  result and is recorded as the last build; a builder that cannot run answers `build-unavailable` and
  records nothing.
- `DELETE /plugins/drafts/:pluginId/:draftRevision` discards a plugin that is not active,
  from a first-party app only (`PluginFirstPartyAppRequired` otherwise), fenced on the draft
  revision: it deletes the workspace and any pending activation and makes the plugin `inactive`, for
  the collector to remove; an uninstalled plugin keeps its last revision. An active plugin answers
  `plugin-activated`. A retry with
  the same `idempotency-key` header succeeds after the draft is gone.
- `review` and `activate` take the build of a draft revision, which must still be the workspace's
  build (`draft-revision-stale` otherwise), to [activation approval](#activation-approval). `review`
  answers what activating it needs approved, or null when nothing does; `activate` activates it or
  leaves it pending, and a replayed key returns its first outcome. Neither changes the draft.

The owner-scoped RyotQL tables `pluginWorkspace` and `pluginWorkspaceFile` back the management
screen through the `plugin-drafts` recipes. A workspace's `name`, `icon` and `nameCatalogs` (the
name's message in each locale) come from its built revision. `previewable` is `built_previewable`,
which recording a build sets from whether the built client's root route resolves to a screen, the
rule the preview's route resolution and the agent tools' preview outcome share. A file's `text` is
set only when the file `isText`; its contents are never a field.

### Draft revisions

A workspace's build is a draft revision: a revision staged as installs and updates stage theirs (see
[Plugin artifacts and revision identity](#plugin-artifacts-and-revision-identity)), so it is stored
whole but never active and its definitions take no effect. The workspace records it with the draft
revision it was built from; a failed build replaces only the last build's diagnostics, so dry runs,
previews and activation keep using the last successful build until a newer one succeeds. Building the
same tree again reuses the stored revision by its content hash.

Activating a draft revision activates that stored revision, without building it again, and a pending
activation of it has source `draft`. Draft revisions are never deleted by a build: the collector
removes each one that was never activated once nothing references it, so a superseded build stays
usable by a dry run or preview already running. Readers that must see a draft's declarations
(preview frames, `plugin-draft` RyotQL sources and dry runs) set `draft` in their
`DefinitionReadContext`, which accepts a revision only while it is still the owner's workspace build
(`isOwnDraftRevision`), instead of the effective installation; previews are described in the
[page preparation README](../pages/preparation/README.md).

### Dry runs

`OperationsService.tryDraft` runs one `user`-auth operation of a workspace's build with commit
disabled. It refuses a draft revision that is not the workspace's build as `draft-revision-stale`
and an operation the build does not declare as `operation-not-found`. The run uses a `dryRun` user
principal pinned to the build, its operation script and a `draft` configuration revision owned by
the user with no installation, resolved from the installation's stored configuration (or `{}`)
against the build's schema when the dry run starts; a configuration that does not resolve is the
run's failure. The sandbox offers that principal only the
dry-run capability allowlist (see [script capabilities](../scripts/README.md#capabilities)). Its
`httpCall` reaches only an origin both the build and the plugin's active revision allow, each with
its own configuration, so a plugin with no active revision reaches none. The operation's
changes then go to `ScriptChanges.validate` instead of a commit (see
[validation](../changes/README.md#validation)), so the result is the operation's output, its logs and
a `ChangeSetSummary`, or the run's or the changes' failure, and no row, receipt, trigger or fold is
written. Only the policies of the user's effective plugins run; the draft's own policies do not. A
build rebuilt while the run was in flight answers `draft-revision-stale` too. `ChangeSets.commit`
refuses a dry-run principal as its writer.

### Trials

`plugin_draft_trial`, written only by `PluginDraftRepository`, keeps a row per workspace,
kind (`operation` or `query`), name and signature that a completed dry run tried. An entry's
signature is the SHA-256 of its manifest entry (`operations[]`, or `queries[name]`) with the content
hash of its compiled script, if it has one. A recording never replaces another, so a dry run that
finishes late against an older build can't undo a newer one's. Each recording then drops the
signatures neither the workspace's build nor its active revision declares, which keeps the rows
bounded by those two revisions; reverting an entry to a form only an older build had makes it
untried again. Rows outlive builds, so a rebuild that leaves an entry and its script alone keeps it
tried, and the collector never waits on them; they cascade with the workspace and are not backed
up. Compiled scripts bundle the backend SDK, so a Ryot upgrade that rebuilds them changes their
content hashes and resets their trials.

`PluginDraftService.activationUntried` lists the build's `user`-auth operations and declared
queries whose signature differs from the active revision's (or that it lacks) and from every trial's.
Integration operations can't be dry-run, so they never count. Once `answerUntried` records that an
activation of the build at a draft revision answered that list (`plugin_draft.untried_draft_revision`),
an activation of that draft revision acknowledging them gets none; an acknowledgement before that
answer gets the list. Draft reviews, and the review of a draft build left pending, carry the count
as `untried`.

### Captures

`plugin_draft_capture`, written only by `PluginDraftRepository`, keeps a workspace's latest
capture of its build's preview in each layout (`phone` or `full`): a JPEG with its pixel size and the
revision and draft revision it shows, kept as plain values. `PUT
/plugins/drafts/:pluginId/captures/:layout` saves one from a first-party app with Pro
(`PluginFirstPartyAppRequired` and `entitlement-required` otherwise). The image is at most
`PLUGIN_CAPTURE_MAX_BYTES`; one that is not a JPEG whose frame header (`drafts/jpeg.ts`) declares
a size with a long edge of at most `PLUGIN_CAPTURE_MAX_EDGE` pixels answers `validation-failed`.
Under the draft write fence and the workspace's row lock, a revision and draft revision that are not
the workspace's build answer `draft-revision-stale` with the current draft revision. Saving replaces
the layout's row under a new ID, so a capture's ID always names the same image, and `GET
/plugins/drafts/captures/:captureId` returns it to its owner until a newer capture replaces it
(`capture-not-found`). `ownedCapture` is the one read of a capture by ID, for its owner with Pro;
that route and the assistant build on it. `latestCapture` reads the owner's newest capture of a workspace, in one
layout or either, with the draft's current draft revision, for the agents'
[`plugin_capture`](../agent-tools/README.md#drafts-and-documentation). Captures cascade with the
workspace and are not backed up.

## Activation approval

Each install, package update, push and rebuild stages its candidate as an inactive revision, reviews
it against the active revision as inspection does, and activates it when the review lists no changes
and no impact. Activating a workspace build (`activateDraft`) reviews the build its workspace already
staged the same way, also refusing removed declarations that are still referenced. Otherwise only an
approver whose `approved` changes and impacts cover the review activates it; an approver without
that answers `activation-review-stale`, so the person reviews again. The approvers are a
first-party caller (approval in Ryot), Ryo once the person approved the review on its call, and an
MCP client whose confirmation the person accepted (see [agent tools](../agent-tools/README.md)). Any other caller, and every push and rebuild, leaves the
revision in `plugin_pending_activation` with its review and source (`install`, `update`, `push`,
`rebuild` or `draft`), replacing an earlier pending candidate with a new `reviewRevision`.
Creating the row admits one notification keyed `plugin-activation:<pendingId>`; a candidate that
replaces it updates the row silently. A first install then has a `pending` plugin and no
installation. The pending revision runs nothing until it is approved, and backups don't carry it;
restoring a package discards any activation pending over its plugin. A review with more changes than
`PLUGIN_ACTIVATION_REVIEW_LIMITS` allows answers `activation-review-too-large`, as inspection does. Supplying `config` without such approval answers
`approval-in-ryot-required` (403), so configuration is only entered in Ryot. Activating deletes the
pending row.

Review blocks changes that would rewrite or remove stored events. The final transaction
also guards against cascades that would remove recorded history. The existing revision
stays active when Ryot refuses the update.

An approved activation with data impact applies it through the `PluginActivationRetirements` port:
one `ChangeSets` commit of a `retirements` part by a kernel writer naming the plugin, so the stored
rows and the active revision change together or not at all. Its precondition's `lock` takes the
owner's ingestion lock, the plugin's `plugin-config:` lock exclusively and the user's write lock
before the commit's catalog lock; `check` re-checks the activation as approval does and recounts the
impact; and `written` activates the revision. A recount beyond the approved counts answers
`activation-review-stale`, after a pending activation records it in its review with a new
`reviewRevision`. A recount that finds no affected rows activates without the commit. A first-party
update whose approval covers an impact stages its revision, then commits once its staging
transaction has; an approved workspace build, already staged, commits directly, fenced on the
workspace still holding the build and on the active revision it was reviewed against.

`POST /plugins/pending-activations/:id/approve` and `DELETE /plugins/pending-activations/:id/:reviewRevision`
take a person's decision on a pending activation. Only a first-party credential may decide; any other
answers `approval-in-ryot-required`. Both are fenced on the `reviewRevision` the person saw, and
approval also on the active revision the candidate was reviewed against, so a replaced candidate, or
for approval a moved active revision, answers `activation-review-stale`, and a decided one
`pending-activation-not-found`. Approving re-checks package availability, the effective definitions
with the owner's other plugins and the system's, dependencies, references to removed declarations,
and the installation's configuration, then activates the revision as a covered install or update does; a
plugin that was only pending gets its installation with an empty configuration. Declining deletes the
row: the plugin keeps its active revision, and one without an active revision becomes `inactive`
unless it has a workspace, which keeps it `pending`. A
declined `rebuild` whose base is still active is recorded as the release's failed rebuild (see
[Rebuilds after an upgrade](#rebuilds-after-an-upgrade)). Every
pending write invalidates the owner's plugin catalog. The owner-scoped RyotQL table
`pluginPendingActivation` and the `plugin-pending-activations` recipe list pending activations with
their reviews.

## System plugin synchronization

`PluginIngestionService` owns system plugin ingestion and environment configuration
resolution. Interactive installation resolves the installed plugin's environment
configuration in its ingestion transaction.

The production server embeds an index of the shipped ZIPs. The build uses the archive reader,
source audits and system manifest checks to derive each exact archive digest, revision content hash
and usage catalog entries. Discovery hashes the bytes it actually reads. A match skips the source
audit and can leave the ZIP compressed if the same revision is active. Other ZIPs go through the
normal archive reader and worker checks. Private installs always compile from source.

Boot prepares all sources before taking the ingestion lock. `synchronizeSystemPlugins` rechecks
the active revisions under that lock and replaces the kernel definitions and all changed bundled
revisions in one transaction. It validates the resulting system set, resolves environment configuration
once for all active system plugins (including those outside the bundle), and quarantines conflicting
installations. Retirement runs after commit. A failed transaction also rolls back its validation record.

The production build hashes the standalone validation worker and includes the Bun revision in
its identity. The database retains one fingerprint of a successful full definition check, covering
that identity, the kernel definitions and every active system plugin's ID, scope, content hash
and decoded manifest in package order. Only the worker's definition check can reuse this record.
Deployment, script and reference checks run every boot. Source execution and incremental
validation run without this cache.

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
Dry runs use `draft` configuration revisions (see [Dry runs](#dry-runs)).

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

`manifest.queries` is an optional record of `document` and `script` entries, each with a title,
description and optional entitlement. A `document` entry carries an authored, parameterized
`PluginRyotQLDocument` whose parameter labels are manifest text, checked at installation like other
manifest text. A `script` entry, which `ryot plugin build` derives from `defineQuery`, names the
plugin's `query` script that computes it, its parameters, and the JSON schema of each named query's
rows; decoding a recorded manifest rejects a row schema that does not convert back to a schema
(`@ryot-io/contract/modules/plugins/query-rows`). Operation metadata is independent and retains its
existing shape. Ingestion validates all document query branches and catalog-dependent controls
against the effective system/private definition set; script entries have no document to validate. A definition set is validated once, in the transaction that produces it:
startup synchronization, a changed system package, uninstall, and installation changes. The immutable `plugin_revision.queries` section is the runtime read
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
closure.

System package ingestion runs its CPU-heavy checks in `PluginValidationWorker`, a pool of one
`@ryot-io/plugin-build/worker` process (`packages/plugin-validation-worker.ts`) speaking
`packages/validation-worker-protocol.ts`. An ingestion leases the worker before it takes the ingestion
lock, so a lock holder never waits for it, and can run two jobs on it.

- `checkSource` runs `checkPluginSource`: catalogs, integration and import schemas, compiled script
  matching, encoding and output audits, the client artifact and the content hash.
- `validateDefinitionSet` validates the active system definition set inside the ingestion transaction,
  answering `{ valid: true }` or `{ valid: false, issue }`.

The manifest decode, `validateSystemPluginDeployment` and each package's manifest references stay in
process and run first, so their errors are reported first. User installations validate in process
(`normalizePluginSource`, `buildValidatedDefinitionSnapshot`): their scoped checks are shorter than a
worker round trip and would serialize concurrent installs behind one process.

A failed check keeps its `PluginValidationError`, as do CPU time and memory over the worker limits. A
worker that cannot start, exits, times out or answers invalidly fails with `CompilerWorkerUnavailable`,
which ingestion raises as a defect so its transaction rolls back. The worker exits when its lease
ends: its peak memory is parse garbage that Bun barely returns, for work that runs only at boot and on
rare administrative installs.

Service integration tests use `RyotQLService.layer` with `unavailableComputedQueriesLayer`,
`isolatedDatabaseLayer`, and `makeAppConfigLayer` from the explicit `modules/ryotql/service`,
`modules/ryotql/computed.test-support`, `testing/isolated-database`, and `testing/effect` package
entry points. Seed through the exported `platform/db/session` and
`schema/tables/combined` modules; fixtures must include the actual installation/revision authority.

`OperationsService.invokeTrusted({ userId, ...command })` is an internal user-operation entrypoint
for persisted server work. It reloads account authorization through `AuthService.resolveTrustedAccount`
and shares HTTP invocation's admission, runtime pins, validation, lifecycle hooks and replay. It
cannot dispatch integration-auth operations or carry the read-only frame flag. Registry source pins
add installation, revision and configuration constraints checked under the ingestion fence.
