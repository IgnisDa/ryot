# 02 · Backups

Starts after phase 01 has merged.

## Goal

A backup taken on any v11 release restores on every later v11 release, and the first schema change
after v11 is caught by CI instead of by a user.

## Today

- The manifest has `format: "ryot-backup"` and `version` fixed at 1; other versions are refused
  (`kernel/backend/src/modules/backups/archive/schemas.ts:210-220`).
- `appVersion` is the constant `"backend-v1"` (`kernel/backend/src/modules/backups/export/job.ts:20`).
- Restore decodes embedded manifests, page definitions, RyotQL documents and compiled artifacts with
  the current schemas only. See `kernel/backend/src/modules/backups/README.md`.

## Work

1. Record the real Ryot release in `appVersion`, from the same source phase 01 uses.
2. Restore refuses a backup written by a newer release with a `Message` naming the release it needs.
3. Restore decodes, passes the sections through one `upgrade` function keyed on the writing release
   (identity today), then validates against current schemas. Embedded plugin manifests go through
   phase 01's manifest upgrade step, not a second one.
4. Commit a small golden backup exported by the current code as a test fixture, with a test that
   restores it and checks representative records. Document how and when to regenerate it (only on
   purpose, never to make a failing test pass).
5. Update the backups README and `apps/docs/src/content/docs/self-hosting/backups.mdx` if user-visible
   behavior changes.

## Done when

- Tests cover same release, older release, newer release refused, and the golden fixture restore.
- Affected package checks and tests pass, plus the backup e2e files.

## Decisions

- **`appVersion` is `ServerRelease`.** Export reads the same `Context.Reference` phase 01 compares
  archives against (defaulting to `RYOT_VERSION`, the system configuration value), so there is one
  release source and tests override it per effect. The field keeps its name; it already meant "the
  application that wrote this".
- **The backup rule is stated on its own.** `requiredArchiveRelease` refuses a backup only when
  both its `appVersion` and the server release parse (phase 01's `parseVersion`) and the backup's is
  newer (`compareVersions`); a `0.0.0` or a value that is not a version (`unknown`, a bare SHA) on
  either side never blocks, and earlier releases, earlier majors included, restore through the
  upgrade step because a backup can't be rebuilt. It reuses phase 01's parsing and ordering (develop
  builds by commit count, prereleases before their release) but not `versionCompatibility`, whose
  workspace and rebuild outcomes describe plugin archives and are changing in phase 01.
- **The release is checked before anything else can fail.** Restore reads only `appVersion` from
  the parsed manifest before validating it, and a failure while reading the ZIP (an entry this
  release does not know, structure checks) is replaced by `ryot-upgrade-required` when the completed
  manifest names a newer release. Path and limit checks still stop reading at once; only the reported
  failure changes, so a newer backup asks for its release instead of reading as damaged.
- **A separate error, not a new archive error reason.** `BackupRyotUpgradeRequired { release }` is
  not a damaged or unsupported archive, so it stays out of `BackupArchiveError` and maps to a new
  `BackupRunFailure` `{ code: "ryot-upgrade-required", release }`, mirroring phase 01's code. The
  client shows "Newer Ryot needed" with the release; the copy is in all seven kernel locales.
- **One upgrade function, per entry.** `upgradeArchiveValue(release, path, value)` in
  `archive/upgrade.ts` runs on each parsed JSON entry (manifest, profile, metadata sections and every
  streamed NDJSON record) before schema validation, through a required `upgrade` option on the NDJSON
  decoder, so no reader skips it and streaming memory stays independent of record count. It receives
  the parsed writing release, or `undefined` for one that is not a version. Keying on the section path
  lets a future step change one section without touching the others. The format `version` stays 1.
- **Embedded manifests are stored raw and decode once, in the reader.** A private plugin record
  keeps its manifest as the plugin's revision recorded it (`ArchivePrivatePluginRecord`, `manifest:
unknown`), the form its content hash covers, so export writes the repository's recorded manifest
  and the archive writer writes whatever recorded form it is given. The backup reader decodes it
  once through phase 01's `upgradePluginManifest` (keyed on the plugin's own `ryotRelease`, not the
  backup step) and returns `ArchivePrivatePlugin` with both the decoded `manifest` and the
  `recordedManifest`. Restore checks the decoded manifest with `checkPluginSource`, and the content
  hash and the persisted revision use the recorded one. This replaces the first design, where the
  schema field itself decoded through `upgradePluginManifest` and export wrote an upgraded manifest
  that restore then upgraded and hashed again; it was reconciled with phase 01's recorded-manifest
  design when this branch merged.
- **Restored private plugins follow the boot sweep's rule.** The restore writer computes each private
  installation's state against `ServerRelease` with phase 01's `pluginManifestCompatibility`, on
  the manifest it already decoded (the boot sweep's `retainedManifestIncompatibility` would decode it
  again), and restores one it can't run as `incompatible` with `rebuild-required`
  or `ryot-upgrade-required` (no health reason, like the sweep). A package identity conflict still
  takes precedence; an archived `incompatible` intent is kept otherwise.
- **A newer plugin whose manifest no longer decodes refuses the backup.** A plugin can't be persisted
  without a manifest this server reads, so restoring it as incompatible is impossible. The reader
  decides this from the result of its one decode rather than a separate probe. When its
  recorded release is newer by phase 01's rule (only reachable through a backup whose own release
  never blocks, such as one from an `unknown` server), restore fails as `ryot-upgrade-required` naming
  the plugin's release. An undecodable manifest that needs a rebuild instead (no newer release) still
  fails as an invalid entry; there is no backup failure for "rebuild this plugin" (see open question
  in the report).
- **Golden fixture.** `kernel/backend/src/modules/backups/fixtures/11.0.0.zip` (about 5 KB) is
  exported by the real export job with `ServerRelease` `11.0.0`: a profile with non-default
  preferences, a private plugin (entity, event and relationship schemas, recording `ryotRelease`
  `11.0.0`), two plugin entities and a kernel collection, a plugin relationship and a `member-of`,
  one event with properties, a custom results-table saved view with a RyotQL document, and a cancelled
  reminder. `11.0.0` is the release the fixture stands for, not the checkout's `git describe`, so the
  first post-v11 upgrade step can key on it. The same test file's export test writes it only with
  `RYOT_WRITE_GOLDEN_BACKUP=1` (Turbo does not pass that variable, so it runs through the package
  script) and refuses to replace an existing fixture, so regenerating means deleting it on purpose;
  without the variable the test still exports and checks the recorded release. The restore test runs
  the real restore job on 11.0.0, 11.4.2 (plugin ready) and 12.0.0 (plugin `incompatible`,
  `rebuild-required`) and checks representative rows; another test restores on 10.6.3 and expects the
  failure with nothing written. Regeneration rules are in the backups README.
- **Page artifacts across a client version change (phase 03).** Archived page and captured
  composition artifacts decode their recorded format, API, compiler and bridge versions as data, and
  a page artifact's hash is checked with the versions it records, so a backup taken before a client
  version change (including across a major) still restores. A restored published page artifact that
  is not current is persisted unchanged and the restore transaction queues phase 03's
  `page-artifact-rebuild` job, which rebuilds it from its restored source; restore itself never
  compiles. Export loads stored artifacts the same way, so an outdated page or a snapshot no longer
  fails an account's export.
