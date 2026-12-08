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
- **`parseVersion` reads the server's `git describe` value as the develop version published from that
  commit** (`v11.0.0-5-gabc` is `11.0.1-develop.5.gabc`; after a prerelease tag the core stays the
  same; `-dirty` is dropped), which is the same mapping `ci/packages/version.ts` uses for npm develop
  versions. Precedence ignores a develop version's commit identifier, because CI abbreviates the SHA to
  12 characters for npm while `git describe` uses its own length, and builds from one commit count
  share the version anyway.
- **Rule order:** an unparseable recorded release needs a rebuild; `0.0.0` on either side, or a
  running value that is not a version (`unknown`, a bare SHA from `--always`), is compatible; a newer
  build is `ryot-upgrade-required` naming the formatted recorded release; another major is
  `rebuild-required`; otherwise compatible. A build from a _newer major_ is reported as needing a
  newer Ryot rather than a rebuild, because upgrading Ryot is what makes that exact archive install
  (see open question below).
- **Release sources per channel.** The server side is `ServerRelease`, a `Context.Reference` in
  `kernel/backend/src/platform/build-info.ts` defaulting to `RYOT_VERSION`, the same value the system configuration
  response reports; tests override it per effect.
  - Dev (`apps/server/dev.ts`): the server runs with `git describe` of the checkout (possibly
    `-dirty`); shipped and locally built archives come from workspaces at `0.0.0`, which match
    everything.
  - Develop: the image gets `git describe --tags --always` from `validate.yml`
    (`v11.0.0-N-gSHA`), and npm packages publish `11.0.1-develop.N.gSHA12`; both parse to the same
    precedence, so an archive built with that commit's CLI matches. An archive from an older develop
    commit is compatible, a later one asks for a newer Ryot.
  - Prerelease/stable: the tag (`v11.1.0-beta.1`, `v11.0.0`) and the npm version
    (`11.1.0-beta.1`, `11.0.0`) are the same version; prereleases order before their release.
  - In-repo builds (shipped plugins, e2e fixtures, docs tooling, `apps/server` assembly): every
    workspace is `0.0.0` (`WORKSPACE_VERSION`), so in-repo archives always match the server built from
    the same checkout. Readers in tooling pass `WORKSPACE_VERSION` as the running release.
- **Markers removed from archives:**
  - Client artifact `format`, `apiVersion`, `compilerVersion` and `bridgeVersion` no longer appear
    in an archive's compiled client metadata. The constants stay in
    `@ryot-io/plugin-client-contract` (as `clientArtifactVersions`) because server-compiled user pages
    (phase 03) and the page composition/bridge runtime still use them; the archive reader restores
    them from that constant, so the server's artifact store keeps its typed metadata unchanged.
  - The backend compiled-script `format` is no longer written to or validated from archives; the
    server stamps `SANDBOX_COMPILED_FORMAT` when it normalizes a package, so the sandbox's own
    executable-artifact check (server-compiled scripts) is unchanged. Backups no longer carry it per
    script either.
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
  The archive reader, the archive writer, the backend's package validation, and retained revision
  reads all decode through it; phase 02 calls it for backup manifests.
- **Reading an archive takes the running release** (`readPluginArchive(input, release)`). The reader
  checks compatibility before decoding, so a newer archive whose manifest does not decode still
  answers "needs a newer Ryot" rather than "invalid archive". Plugin archive errors gain
  `rebuild-required` and `ryot-upgrade-required` (with `release`), which the backend maps to new
  `PluginRequestFailureReason` codes; system plugin discovery uses the same reader, so an
  incompatible bundled archive fails boot like an invalid one.
- **Retained revisions:** the repository decodes stored manifests through `upgradePluginManifest`;
  a failure is the typed `PluginRevisionIncompatibleError` (rebuild, or newer Ryot when the stored
  release is newer), never `DbError`. Routes map it to `PluginRequestError` with the same reasons, or
  `PluginConflictError` `installation-not-ready` (health `incompatible`) where an endpoint declares no
  request error (uninstall).
- **Boot sweep instead of per-read health writes:** a retained revision's compatibility only
  changes with the server release, so `reconcileSystemInstallations` checks every private plugin's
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
