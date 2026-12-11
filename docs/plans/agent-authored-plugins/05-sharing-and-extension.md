# Phase 5: Sharing and Extension

Read [00-overview.md](00-overview.md) first.

## Goal

Users share plugins as source archives, and a recipient's agent can read and extend what they
install (D2, D8).

## Export

- A plugin's owner can export any built revision of their own private plugin as an archive of its
  source. Exports carry no compiled cache: a recipient's server always rebuilds the source, and
  `cache/` is only for the system plugins shipped with the server.
- Export is available from the plugin management screen and as the `plugin_export` agent tool, which
  returns a short-lived download link.
- The package ID `<publisher>/<name>` is kept (D12).

## Install

Installing a shared archive uses phase 1's pipeline and phase 2's activation summary. A system
package with the same ID still quarantines private claims, as today.

A user can install another publisher's plugin and update it from that publisher's archives, but its
draft is read-only: they change it by extending it.

## Extension by dependency

- "Add a feature to Game Sack" creates a new private plugin that declares Game Sack as a dependency.
  It reads Game Sack's item types through manifest queries and RyotQL reads, and writes them only
  through Game Sack's operations, called from its client. The user's Game Sack data never moves, and
  Game Sack updates keep arriving.
- Only client code imports dependencies, so only the client compiler types them: dependency imports
  type-check against the dependency's active source through TypeScript paths.
- `plugin_read` reads the user's own drafts and installed system plugins, never another user's
  plugins, so an agent can learn an API before extending it.

## Touched areas

- `kernel/backend/src/modules/plugins` (export, sources), `modules/agent-tools`
- `packages/plugin-client-compiler`, `packages/typescript-compiler`, `packages/plugin-build`,
  `packages/cli` (dependency typing)
- `kernel/client/src/modules/plugins/management`

## Acceptance

- A plugin exported from one server installs on another, shows its activation summary and runs.
- An extension that imports a misspelled export of its dependency fails to build with a diagnostic
  naming the export.
- Updating the dependency does not change the extension's data or the dependency's data.

## Out of scope

Taking over another plugin's item types and data. A community index or marketplace.
