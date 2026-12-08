# 01 · Plugin archive compatibility

## Goal

A plugin archive built with Ryot `11.0` keeps installing and running on every `11.x` server, an
archive from a newer release is refused with a clear message, and the server never turns an
incompatible archive into a database error.

## Today

- Archive artifacts carry version markers fixed at `1`: client artifact format, compiler, API and
  bridge (`packages/plugin-client-contract/src/artifact.ts:17-39`), the manifest's client
  `apiVersion` (`packages/contract/src/modules/plugins/manifest.ts:314`), and the backend script
  format (`packages/plugin-backend-compiler/src/compiler-protocol.ts:7`, enforced at
  `kernel/backend/src/modules/scripts/registry/executable-artifacts.ts:49`). Each is checked as an
  exact literal.
- The archive does not record which Ryot release built it. `metadata.version`
  (`manifest.ts:341`) is the author's own label.
- The SDK is served by the instance at runtime: trusted SDK imports are external to the plugin bundle
  and resolved through the page's import map (`packages/plugin-client-compiler/README.md:84-85`).
  Every SDK export is therefore a runtime contract.
- "Rebuild required" is inferred from strict-decode failures
  (`kernel/client/src/modules/plugins/management/service.ts:105-122`). A newer archive on an older
  server gets the same misleading message.
- Retained manifests are re-decoded on every read; a failure becomes `DbError` "invalid retained
  manifest" (`kernel/backend/src/modules/plugins/packages/repository.ts:96-101`).
- The author docs require building with `@ryot-io/*` at the server's exact version
  (`apps/docs/src/content/docs/plugins/authoring/building-and-distributing.md:42-57`).
- Published packages share one version derived from git (`ci/packages/README.md`); in the repository
  every workspace is `0.0.0`, and shipped plugin archives are built in-repo.

## Work

1. **Record the build release.** The CLI writes the Ryot release it built with into the archive,
   derived from its own installed package version, never authored by hand. Pick where it lives
   (manifest or archive metadata) and its name.
2. **One compatibility rule.** Wherever the server reads an archive (inspection, install, update,
   system plugin sync from `SERVER_PLUGINS_SYSTEM_DIR`, retained-manifest reads), compare the recorded
   release with the server's own release: same major and not newer is compatible; newer is refused
   with a `Message` naming the release it needs; another major needs a rebuild. Handle develop and
   prerelease versions (`11.0.1-develop.N.gSHA`, `11.1.0-beta.1`) and in-repo `0.0.0` builds so that
   shipped plugins built from the same commit as the server always match. Use the same release value
   the system configuration response reports (`packages/contract/src/modules/system/contract.ts:37`).
3. **Decide the fate of the fixed markers.** Archive compatibility must have one mechanism: the
   recorded release. Remove markers that become redundant for archives; keep those that still serve
   server-compiled artifacts (user pages, phase 03) or protocol framing. Update the root `AGENTS.md`
   rule about version constants to match whatever remains.
4. **One upgrade step.** Add one `upgrade` function for manifests keyed on the recorded release
   (identity today) and route every manifest decode through it, including retained manifests and
   manifests embedded in backups (phase 02 calls it).
5. **No database error for incompatible plugins.** A retained manifest or artifact that is
   incompatible or fails to decode surfaces as a plugin needing a rebuild or a newer Ryot, through the
   existing installation health or failure model, not `DbError`. The client distinguishes "needs a
   newer Ryot" from "rebuild required".
6. **Docs.** Replace the exact-version instruction with the rule above, and document the SDK stability
   promise from the README's settled decisions for plugin authors. Note it in the owning package
   READMEs (`packages/cli`, `packages/plugin-archive`, `kernel/backend/src/modules/plugins`).

## Done when

- Archives built by the CLI carry the release; the server enforces the rule everywhere it reads one.
- Tests cover same version, older minor, newer minor, other major, develop and prerelease versions,
  in-repo builds, and a retained manifest that no longer decodes.
- Affected package checks and tests pass, plus the plugin install e2e files.

## Decisions

- **The release lives in the manifest as `ryotRelease`.** It is a derived manifest field (like
  `operations`), so authored manifests reject it and the CLI writes it from its own installed
  `package.json` version; dependency manifests the CLI embeds carry the same value. The manifest is
  what retained revisions and backups already keep, so one field covers archives, the database and
  phase 02 without a second metadata record.
- **The version rule lives in `@ryot-io/contract/modules/system/version`.** `parseVersion`,
  `formatVersion`, `compareVersions` and `versionCompatibility(built, running)` sit in the client-safe
  contract so the archive reader, the backend and phase 06 clients import one implementation.
  `@ryot-io/release-notes` and the release tooling (`ci/release`, `ci/packages/version.ts`, the docs
  changelog generator, the release-notes service) now import `parseVersion`/`formatVersion` from it
  instead of keeping their own copy; release-only helpers (`compareStable`, `bumpVersion`,
  `releaseChannel`) stay in release-notes.
- **`parseVersion` reads a `git describe --long` value as the develop version published from that
  commit.** After a stable tag it is the next patch (`v11.0.0-5-gabc` is `11.0.1-develop.5.gabc`,
  and the tagged commit itself is `11.0.1-develop.0.gabc`); after a prerelease tag it extends the
  prerelease (`v11.1.0-beta.1-3-gabc` is `11.1.0-beta.1.develop.3.gabc`), so develop builds order
  after their prerelease and before the next one, including `rc` (the review found the old
  `11.1.0-develop.N` both restarted its count at every prerelease and sorted `develop` between `beta`
  and `rc`). A trailing `-dirty` is dropped, also at a tag. Precedence ignores the commit identifier
  after `develop.<commits>`, because npm abbreviates the SHA to 12 characters while other describes
  may differ, and builds from one commit count share the version anyway. A develop build after a
  stable tag still sorts above a later patch prerelease of the next patch (`11.0.1-develop.5` >
  `11.0.1-beta.1`); Ryot cuts prereleases for minors and majors, so this is left as is.
- **Rule order:** an unparseable recorded release needs a rebuild; a running release that is
  `0.0.0` or not a version runs everything; a build at `0.0.0` then needs a rebuild (an archive
  built in a checkout never installs on a released server, which the review flagged); a newer build
  is `ryot-upgrade-required` naming the formatted recorded release; another major is
  `rebuild-required`; otherwise compatible. A build from a _newer major_ is reported as needing a
  newer Ryot rather than a rebuild, because upgrading Ryot is what makes that exact archive install
  (confirmed by the coordinator). A running value that is not a version stays permissive: a
  self-built image (`docker build` without `RYOT_VERSION`) reports `unknown` and accepts every
  archive, because it has no release to compare against.
- **Release sources per channel.** The server side is `ServerRelease`, a `Context.Reference` in
  `kernel/backend/src/platform/build-info.ts` defaulting to `RYOT_VERSION`, the same value the system
  configuration response reports; tests override it per effect. Develop packages and images derive
  their version the same way (the review found a release commit's develop image reporting `v11.0.0`
  while its develop packages were `11.0.1-develop.0`, so the image refused them):
  - Develop and pull requests: `ci/packages/version.ts develop` runs
    `git describe --tags --long --match 'v[0-9]*' --abbrev=12` and publishes the parsed version
    (`11.0.1-develop.N.gSHA12`); `validate.yml` now gives images built from a branch or pull request
    that exact output as `RYOT_VERSION`, so packages and image carry one string.
  - Tags: images get the tag itself (`git describe --tags --exact-match --match 'v[0-9]*'`), packages
    its version without the `v`; both parse to the same version, and prereleases order before their
    release.
  - Local builds (`apps/server/tooling/version.ts`, used by `bun run build` without
    `RYOT_VERSION`) use the same `--long --match` describe plus `--dirty`, so a local build at a tag is
    a develop build, not the release.
  - Checkouts: every workspace is `0.0.0` (`WORKSPACE_VERSION`), so CLI builds in the repository
    (shipped plugins, e2e fixtures) record `0.0.0`. Servers started from a checkout run as
    `WORKSPACE_VERSION`: `apps/server/dev.ts` (it used to pass its `git describe`, which would now
    refuse the checkout's own archives) and the e2e harness (which in CI inherits the build's
    `RYOT_VERSION`). Repository tooling that reads archives (`apps/server` assembly, docs
    configuration generator, e2e fixtures) passes `WORKSPACE_VERSION` too.
  - Shipped system plugins: discovery reads `SERVER_PLUGINS_SYSTEM_DIR` with `WORKSPACE_VERSION`,
    because those archives are built in the same checkout as the server that ships them, so they
    always match it. The release rule therefore doesn't apply to archives an operator adds to that
    directory; they are trusted as part of the deployment.
- **Markers removed from archives:**
  - Plugin client artifacts carry no client artifact versions at all: `PluginClientArtifactMetadata`
    and its hash cover the package, client declaration, imports and files only, the archive reader
    validates that hash as is, and the server stores plugin artifacts with null version columns
    (`client_artifact_server_versions_check`: kernel and page artifacts have all four, plugin
    artifacts none), so a later 11.x that changes a client version constant can't invalidate an 11.0
    archive and no old build is labelled with current versions. The first round instead left the
    versions out of the archive but restored them on read, which the review rejected because the hash
    still covered them. `format`, `apiVersion`, `compilerVersion` and `bridgeVersion` remain on
    server-compiled kernel and page artifacts, compositions and the bridge (phase 03 builds on
    these), as module-private `serverArtifactVersions` in `@ryot-io/plugin-client-contract`.
  - The backend compiled-script `format` is no longer written to or validated from archives, and it
    no longer enters a package's content hash, so retained recovery and update staleness checks never
    depend on a server constant. The server still stamps `SANDBOX_COMPILED_FORMAT` on the script rows
    it stores, because the sandbox run protocol and its executable-artifact check (phase 07 code)
    require a format on every stored script; for archive scripts it means only "run by this release",
    which the recorded-release rule already decided. Backups no longer carry it per script either.
  - The manifest's `client.apiVersion` and the client compiler input's `apiVersion` are removed:
    they were a second archive marker with one possible value. `CLIENT_API_VERSION` moves from
    `@ryot-io/contract` to `@ryot-io/plugin-client-contract`, its only remaining owner, and leaves
    Plugin Kit. The RyotQL plugin field `clientApiVersion`, used only to find plugins that ship a
    client, becomes `hasClient`.
  - Kept: the client bridge protocol version, the sandbox protocol and compiled formats, compiler
    worker protocols, the backup format and the archive file layout, all of which frame protocols or
    server-compiled artifacts rather than plugin archives. The root `AGENTS.md` rule now says the
    recorded release is the only archive compatibility marker and keeps the other constants
    unchanged.
- **One upgrade step:** `upgradePluginManifest` in
  `@ryot-io/contract/modules/plugins/manifest-upgrade` reads the recorded release, applies a private
  identity `upgradeFrom(release, manifest)`, and strictly decodes `PluginManifest`; a manifest that
  records no release fails. `pluginManifestCompatibility` applies the rule to a stored manifest.
- **Recorded and decoded manifests are kept apart.** The form that is stored, hashed and exported is
  the manifest as its archive recorded it; the upgraded manifest exists only in memory. Concretely:
  - `readPluginArchive` returns both `manifest` (upgraded) and `recordedManifest` (as the archive
    stores it). `PluginSource.manifest` is always a recorded manifest (`archiveSource` builds one from
    a read archive), and `NormalizedPlugin` carries `recordedManifest` next to `manifest`.
  - `pluginContentHash` covers the recorded manifest, `PluginRepository.persist` stores it in
    `plugin_revision.manifest`, and `listCompiledPackageArtifacts` returns it as `recordedManifest`,
    which backup export now writes instead of the decoded manifest (phase 02 relies on this; its
    archive schema still types the field as `PluginManifest`, so export strictly decodes the recorded
    form to type it, which phase 02 replaces with its raw field). Retained recovery and retained
    artifact validation recompute the hash from the recorded manifest, so a later non-identity
    upgrade can't make an unchanged revision look stale.
  - `upgradePluginManifest` runs exactly once at each decode boundary, always on a recorded
    manifest: the archive reader, retained revision reads, `decodePluginManifest` in the backend
    (ingestion of a recorded source, the validation worker's request, backup restore). Nothing
    passes an upgraded manifest back into it: `normalizePluginSource` takes the manifest its caller
    decoded together with the recorded source, retained recovery checks only the release recorded
    in the manifest it already read, and system plugin sources reach ingestion as recorded sources.
    The archive writer decodes its input strictly with `PluginManifest`, because a manifest being
    written is in the current shape and becomes the recorded form. The first round re-ran the
    upgrade on decoded manifests in these places. Test sources built in memory go through the same
    decode (`normalizeInMemorySource`), and packages a test builds and persists directly record
    their manifest as built (`recordedAsBuilt`), so a spread-in manifest override is what gets
    stored. The writer's input type is exported as `PluginArchiveInput`, since a package being
    written has no recorded manifest yet.
  - Open for the first non-identity upgrade: `plugin_revision`'s section columns are derived in the
    database from the stored (recorded) manifest, so once an upgrade changes a section's shape they
    must be derived from the upgraded manifest instead, or revisions migrated.
- **Reading an archive takes the running release** (`readPluginArchive(input, release)`). The reader
  checks compatibility before decoding, so a newer archive whose manifest does not decode still
  answers "needs a newer Ryot" rather than "invalid archive". A newer archive fails with its own
  tagged error, `PluginArchiveRyotUpgradeRequired { release }`, and an earlier major or unrecorded
  release with the `rebuild-required` archive reason; the backend maps them to the new
  `ryot-upgrade-required` and `rebuild-required` `PluginRequestFailureReason` codes.
- **Retained revisions:** the repository decodes stored manifests through `upgradePluginManifest`;
  a failure is the typed `PluginRevisionIncompatibleError` (rebuild, or newer Ryot when the stored
  release is newer), never `DbError`. One unreadable revision must not lock its owner out (review
  blocker), so each caller decides:
  - Bulk private reads (`listPrivateForUser`: dependency checks, install and inspect of other
    plugins, home view, backup restore) leave it out: it can't run, and the boot check turns it off.
    `listUnreadablePrivateForUser` returns the ones left out.
  - Backup export refuses with a new `plugin-unreadable` run failure (`packageId` on the wire, a
    generic "Plugin needs updating" notice in all seven locales, since the manifest that names the
    plugin is what can't be read) rather than exporting an account without the plugin its data
    belongs to. The owner fixes it by updating or uninstalling the plugin.
  - Update and uninstall resolve their target with `findPrivateTargetForUser`, which returns the
    identity, status and content hash without decoding. An update over an unreadable revision skips
    `validateAdditiveSchemaEvolution` and `findReferencedRemovedDeclarations`, which compare against
    the previous manifest that can't be read; the rebuilt archive is otherwise validated as any
    install. `findPrivateByPackageIdForUser` returns only identity and status, its callers' only use.
    `hasEntityReferences` lost its unused `entitySchemaSlugs` argument, so uninstall needs no manifest.
  - Everything else that needs the manifest (settings, home view, re-enable) fails with the typed
    error, which routes map to `PluginRequestError` with the same reasons, or
    `PluginConflictError` `installation-not-ready` (health `incompatible`) where an endpoint declares
    no request error.
  - System plugin reads keep failing on an unreadable revision; system plugins are re-ingested from
    the shipped archives at boot.
- **Boot sweep instead of per-read checks:** reads of a retained revision that decodes don't check
  its recorded release. A retained revision's compatibility only changes with the server release,
  which only changes with a restart, so `reconcileSystemInstallations` checks every private plugin's
  active revision once per boot, each under the ingestion lock in its own transaction, and marks the
  installations it cannot run `incompatible` with `incompatibilityReason` `rebuild-required` or
  `ryot-upgrade-required` (the column's check constraint is widened in the unreleased baseline
  migration; `drizzle-kit generate` reports no diff). It does not retire ingestion: an `incompatible`
  installation is already non-executable. Re-enabling runs retained recovery, which re-checks the
  release; updating with a compatible archive clears it as before. System plugins are not swept:
  they are re-synced from the bundled directory on every boot.
- **Client:** the management service no longer infers "rebuild required" from decode issues; it
  renders the backend's `rebuild-required` and `ryot-upgrade-required` reasons, the latter as
  `client.plugins.error.ryot-upgrade-required` naming the release. The installation panel shows a
  distinct notice for each incompatibility reason. New messages are in all seven kernel locales.
- **Develop databases need a reset.** The baseline migration was edited in place (the installation
  incompatibility check constraint and the nullable client artifact version columns), and revisions
  stored before this change record no `ryotRelease`.
