# Phase 5: Sharing and Extension

Read [00-overview.md](00-overview.md) first.

## Goal

Users share plugins as source archives, and a recipient's agent can read and extend what they
install (D2, D8).

## Export

- A plugin's owner can export any revision as an archive: source tree plus the server's compiled
  cache for that revision.
- Export is available from the plugin management screen and as an agent capability.
- The package ID is kept (open question 3 in the overview decides how authored IDs are chosen).

## Install

Installing a shared archive uses phase 1's pipeline and phase 2's activation summary. A system
package with the same ID still quarantines private claims, as today.

## Extension by dependency

- "Add a feature to Game Sack" creates a new private plugin that declares Game Sack as a dependency
  and reads and writes its item types through its declared exports, queries and operations. The
  user's Game Sack data never moves, and Game Sack updates keep arriving.
- Dependency imports type-check against the dependency's source: the client and backend compilers
  generate declarations for `@ryot-io/plugins/<alias>/<export>` from the installed dependency's
  stored source instead of typing them `any`
  ([`generated-source.ts`](../../../packages/plugin-client-compiler/src/generated-source.ts)).
- `plugin_read` can read an installed dependency's source, so an agent can learn an API before
  extending it.

## Touched areas

- `kernel/backend/src/modules/plugins` (export), `modules/agent-tools`
- `packages/plugin-client-compiler`, `packages/plugin-backend-compiler` (dependency declarations)
- `kernel/client/src/modules/plugins/management`

## Acceptance

- A plugin exported from one server installs on another, shows its activation summary and runs.
- An extension that imports a misspelled export of its dependency fails to build with a diagnostic
  naming the export.
- Updating the dependency does not change the extension's data or the dependency's data.

## Out of scope

Taking over another plugin's item types and data. A community index or marketplace.
