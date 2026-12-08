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

_Filled in by the implementer._
