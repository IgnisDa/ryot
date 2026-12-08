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

_Filled in by the implementer._
