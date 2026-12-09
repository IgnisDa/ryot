# V11 foundations

Work to finish before `v11.0.0` ships. Each phase changes something that third parties, stored data
or deployed clients will depend on once v11 is public, so changing it after release would break
them. Features that can be added later without breaking anything are out of scope (see
[Deferred](#deferred)).

This folder is a working plan for the agents doing the work. Delete it once every phase has merged;
lasting architecture and rationale belong in the owning package's README.

## Phases

| Phase                            | What it settles                                                                                | Checkout | Wave | Status |
| -------------------------------- | ---------------------------------------------------------------------------------------------- | -------- | ---- | ------ |
| [01](01-plugin-compatibility.md) | Archives record the Ryot version that built them; the server enforces same-major compatibility | main     | 1    | merged |
| [07](07-per-user-sandbox.md)     | Code a user installed runs in that user's own sandbox process                                  | worktree | 1    | merged |
| [04](04-plugin-permissions.md)   | Plugins declare the sites they call; reserved publisher names                                  | main     | 2    | merged |
| [02](02-backups.md)              | Backups record their release and restore through one upgrade step; a golden v11 backup fixture | worktree | 2    | merged |
| [05](05-ownership.md)            | Plugins see an ownership field instead of raw `userId`; writes separate actor from owner       | main     | 3    | merged |
| [06](06-client-version.md)       | The server tells mobile and extension clients whether they are compatible                      | worktree | 3    | merged |
| [03](03-user-page-artifacts.md)  | User pages and shared pages keep working after the page compiler or bridge changes             | main     | 4    | merged |

Phases 01 and 04 both change the plugin manifest and the CLI, so 04 starts after 01 merges. Phase 02
upgrades embedded manifests through phase 01's upgrade step, and phase 03 builds on phase 01's
version rules.

## Settled decisions

- **SDK stability promise.** Within one major version, the plugin SDK runtime exports, the iframe
  bridge protocol and the plugin manifest only change additively; the SDK runtime ignores fields and
  message types from the host it doesn't know, so additive host-to-runtime changes are always safe.
  Breaking changes wait for the next major. An archive built with Ryot `X.y` runs on any `X.z` server where `z >= y`. Patch releases never
  add an endpoint or response field that clients rely on; new client-facing API ships in minor
  releases, so the mobile app and extension need a server of their major and at least their minor.
- **Version check replaces "build at the exact server version".** The CLI records the release it
  built with; the server accepts same major and not newer, refuses a newer archive with "needs Ryot
  … or later", and asks for a rebuild across majors.
- **One upgrade step per external container.** Data that lives outside the database (plugin archives,
  retained manifests read from them, backups) is decoded, passed through one upgrade function keyed on
  the version that wrote it (identity today), then validated against current schemas. Data stored in
  the database is upgraded by server migrations and needs no version field of its own; this
  replaces the earlier idea of versioning every saved RyotQL document.
- **Network permissions for every plugin.** System and private plugins alike declare the sites
  their scripts call, and the kernel enforces it. Media lists its providers.
- **Ownership, not `userId`.** Plugin-facing queries see whether a row is global or the user's own.
  Default visibility stays "own and global" permanently; shared data will only ever arrive through
  explicit new sources. Writes carry an actor and an owner, still required to be equal.
- **Per-user sandbox processes for user-installed code.** Replaces the 2 Dec decision to keep
  user-tier processes shared, because the slot plan already budgets one process per slot. System
  plugins keep shared processes. There is no setting.
- **Clients learn compatibility from the server.** The system configuration response says which
  client versions the server supports; the mobile app and browser extension check it.

## Deferred

These are additive and do not need to ship in v11: lowering sandbox limits or shrinking per-slot
overhead, fairness between users in sandbox admission, offline sync and client-supplied IDs, an
instance reference on website customers, environment-variable aliases, public profiles, a plugin
registry, archive signatures, and running several backend processes.

## Rules for every phase

- Read the root `AGENTS.md`, any child `AGENTS.md`, and the READMEs of the code you change. They
  override anything here.
- Ryot is greenfield: no compatibility paths, shims or retained obsolete APIs. Keep one way of doing
  each thing, keep code DRY, and lift shared code to the package that owns it.
- Technical decisions are yours; record them in the phase file's **Decisions** section with a line
  of reasoning. Product decisions (anything a user, operator or plugin author would see or have to
  do differently, beyond what this plan settles) go back to the coordinator as questions. Do not
  guess them.
- User-facing text follows the copy and UI guide, crosses boundaries as a `Message`, and changes in
  every locale of the catalog.
- Machine load: check `uptime` before each heavy job (type check, build, test run, e2e run, Docker
  work). Wait while the 1-minute load is above 8 or still climbing. Run one heavy job at a time, with
  narrow root-level `--filter` Turbo runs.
- Validation: make the affected packages' checks pass, then their tests, then the affected e2e files
  only. Do not run repository-wide `bun run check` or the whole e2e suite; the coordinator does the
  repository-wide check at the end.
- Docs: update the owning READMEs and `apps/docs` pages in the same change.
- Release notes: v11 is unreleased, so these changes ship as part of `v11.0.0` and add no fragment.
- Commit on the checkout you were given with conventional commit messages. Do not push, open a pull
  request, or rewrite history.
- Report: what changed (files and commits), the decisions you made, check and test results with
  commands, and anything left open.

## Coordination

The coordinator runs each phase as implement, then an independent read-only review, then fixes, then
merges. Worktree phases are merged into `v11-foundations` when they finish. The branch is pushed and
a pull request against `ultra-rewrite` opened only when the user asks.
