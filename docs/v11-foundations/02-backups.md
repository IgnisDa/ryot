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
- **"Newer" reuses `versionCompatibility`.** Restore is refused exactly when
  `versionCompatibility(appVersion, running)` is `ryot-upgrade-required`, and names its formatted
  release. Its other outcome, `rebuild-required`, is accepted for backups: a backup cannot be
  rebuilt, and the upgrade step is what carries an earlier release's data forward. So develop builds
  order by commit count, prereleases come before their release, `0.0.0` on either side and a running
  release that is not a version (`unknown`, a bare SHA) match everything, and a written release that
  is not a version (a server that ran as `unknown`) also restores, since that server wrote the
  current shape as far as anyone can tell.
- **The release is checked before the manifest is validated.** Restore reads only `appVersion` from
  the parsed manifest first, so a newer backup whose format this server does not know (for example a
  later `version`) still asks for the newer Ryot instead of reporting an unsupported archive.
- **A separate error, not a new archive error reason.** `BackupRyotUpgradeRequired { release }` is
  not a damaged or unsupported archive, so it stays out of `BackupArchiveError` and maps to a new
  `BackupRunFailure` `{ code: "ryot-upgrade-required", release }`, mirroring phase 01's code. The
  client shows "Newer Ryot needed" with the release; the copy is in all seven kernel locales.
- **One upgrade function, per entry.** `upgradeArchiveValue(release, path, value)` in
  `archive/upgrade.ts` runs on each parsed JSON entry (manifest, profile, metadata sections and every
  streamed NDJSON record) before schema validation, through an `upgrade` option on the NDJSON decoder,
  so streaming memory stays independent of record count. Keying on the section path lets a future
  step change one section without touching the others. The format `version` stays 1.
- **Embedded manifests decode through `upgradePluginManifest` once.** The archive schema's private
  plugin `manifest` field decodes through phase 01's function (keyed on the plugin's own
  `ryotRelease`), not through the backup step. Private plugin restore then used to decode the already
  decoded manifest again (`decodePluginManifest`, and `normalizePluginSource` inside it), which would
  apply a non-identity upgrade twice; it now checks the decoded manifest with `checkPluginSource`
  directly. Phase 01's other `normalizePluginSource` callers that pass an already decoded manifest
  are unchanged (see open notes in the report).
- **Golden fixture.** `kernel/backend/src/modules/backups/fixtures/11.0.0.zip` (about 5 KB) is
  exported by the real export job with `ServerRelease` `11.0.0`: a profile with non-default
  preferences, a private plugin (entity, event and relationship schemas, recording `ryotRelease`
  `11.0.0`), two plugin entities and a kernel collection, a plugin relationship and a `member-of`,
  one event with properties, a custom results-table saved view with a RyotQL document, and a cancelled
  reminder. `11.0.0` is the release the fixture stands for, not the checkout's `git describe`, so the
  first post-v11 upgrade step can key on it. The same test file's export test writes it only with
  `RYOT_WRITE_GOLDEN_BACKUP=1` (Turbo does not pass that variable, so it runs through the package
  script); without it the test still exports and checks the recorded release. The restore test runs
  the real restore job on 11.0.0 and 11.4.2 and checks representative rows; a third test restores
  on 10.6.3 and expects the failure with nothing written. Regeneration rules are in the backups
  README.
