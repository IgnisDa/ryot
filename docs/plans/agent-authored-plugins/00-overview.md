# Agent-Authored Plugins

Let Ryo and MCP agents build anything a plugin can do today (item types, operations, automations,
crons, providers, importers, integrations, screens, queries and views) directly on a Ryot server,
without the user installing Node, Bun or the plugin toolchain. Plugins stay the single unit of
extension and sharing; user pages are folded into them.

Phases:

1. [Source archives and server builds](01-source-archives-and-server-builds.md)
2. [Plugin authority and activation approval](02-authority-and-activation.md)
3. [Authoring workspace and agent tools](03-authoring-workspace-and-agent-tools.md)
4. [Pages become plugins](04-pages-become-plugins.md)
5. [Sharing and extension](05-sharing-and-extension.md)
6. [Scale, guidance and feedback](06-scale-guidance-and-feedback.md)

Each phase leaves the repository releasable. Phases 1 and 2 are prerequisites for 3; 4 depends on 3;
5 depends on 1.

## Problem

Building a plugin today means installing Bun, cloning a package layout, writing TypeScript, running
`ryot plugin build` and uploading the archive. Agents can only author user pages, which are client
code over read-only queries. A beta tester's agent-built "Game Sack episode progress" page shows the
ceiling:

- It could not persist its own state: its iframe has no browser storage, and device storage
  (`useDeviceStorage`) is keyed by plugin ID, which a page does not have.
- It tried to use collections as a key-value store because it could not declare an `episode` item
  type.
- Its 436 episodes and 4,011 games had no item type, provider or fold to live in.
- It leaked machinery into its copy ("waits on Ryot's collection-write fix").

Each of these is a plugin capability the agent could not reach.

## Goals

- An agent with Ryo or an MCP connection can create, edit, build, preview, dry-run and activate a
  private plugin end to end.
- One build path: the server builds every plugin from source. The CLI pushes source.
- One extension unit: user pages are plugins with a client route.
- Users approve anything that grows a plugin's authority; iterating within approved authority does
  not interrupt them.
- Plugins remain shareable as archives, and shared plugins are readable and extensible by the
  recipient's agent.

## Non-goals

- Closed-source plugins.
- A separate draft data namespace. Drafts preview read-only against real data and dry-run
  operations.
- Taking over (forking with data ownership transfer) another plugin. Extension is by dependency.
- An admin plugin management page. Private plugins stay visible only to their owner (and the
  admin through existing administration paths).
- A no-code schema builder. Agents are the authoring interface.
- Migrating existing user pages (D11).

## Decisions

| #   | Decision                                                                                                                                                                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | Plugins are the only extension unit. User pages are removed; a page is a plugin with a client route. Publications and saved-view renderers reference plugin exports.                                               |
| D2  | Archives carry the authoring source tree. System plugins ship a verified build cache; the server never reuses an uploaded cache for private plugins, which always build from source.                               |
| D3  | The server owns the only build pipeline. `ryot plugin push` uploads source; a local build is at most a convenience check.                                                                                          |
| D4  | Author code never executes in the server process. Manifest evaluation and declaration extraction run inside the plugin sandbox.                                                                                    |
| D5  | Outbound access stays per-plugin `httpOrigins`. Agents may declare any public origin; private networks still need `SERVER_EGRESS_ALLOWED_NETWORKS`.                                                                |
| D6  | Activation is gated by authority growth (option C). A revision that adds no authority activates without a prompt. Growth needs approval through the credential's channel, or in Ryot for `unattended` credentials. |
| D7  | Drafts preview read-only against real data. Operations can be dry-run: the server runs them against the draft and returns the change set without committing.                                                       |
| D8  | Extension is by dependency. Dependency imports type-check against the dependency's source.                                                                                                                         |
| D9  | Private plugins stay owner-private.                                                                                                                                                                                |
| D10 | Private plugins may make breaking schema changes. The activation approval lists the data impact; on activation, values that no longer validate are removed and items of removed types deleted.                     |
| D11 | Existing user pages are dropped, not migrated.                                                                                                                                                                     |
| D12 | A user picks a publisher name once (defaulting to their account name); every plugin they author is `<publisher>/<name>`, and export keeps that ID.                                                                 |

## Current state this plan builds on

- The server already runs both compilers: user pages compile through
  `ClientPluginCompiler.compilePage`, the client compiler's `kind: "page"` input (removed in phase 4),
  and standalone scripts compile through the sandbox compiler supervisor
  ([`scripts/registry/compiler.ts`](../../../kernel/backend/src/modules/scripts/registry/compiler.ts)).
- Plugin sources import only from closed registries
  ([client](../../../packages/plugin-client-compiler/README.md),
  [backend](../../../packages/plugin-backend-compiler/README.md)), so a build needs no npm install or
  network access.
- `ryot plugin build` ([`packages/cli/src/build.ts`](../../../packages/cli/src/build.ts)) derives
  declarations by importing `manifest.ts`, every `backend/**/*.sandbox.ts` and installed dependency
  packages with Bun's native `import()`
  ([`declare.ts`](../../../packages/cli/src/declare.ts)). This is the step that cannot move to the
  server unchanged (D4).
- Private, per-user plugins, immutable revisions, additive schema evolution
  ([`schema-evolution.ts`](../../../kernel/backend/src/modules/plugins/packages/schema-evolution.ts))
  and per-user sandbox processes already exist
  ([plugins README](../../../kernel/backend/src/modules/plugins/README.md)).
- Page authoring already has revision-fenced drafts, server compilation, read-only previews,
  publish, write grants with an authority revision, idempotent commands and stale-artifact rebuilds.
  Phase 3's workspaces replace it, and phase 4 removes it.
- Script metadata is statically analyzed: capabilities, configuration keys, OAuth fields and
  executable dependencies per entry.
- `confirm` MCP credentials already confirm writes through form elicitation; Ryo has in-app
  approvals ([MCP README](../../../kernel/backend/src/modules/mcp/README.md),
  [agent tools README](../../../kernel/backend/src/modules/agent-tools/README.md)).
- Operations return change sets that `ChangeSets.commit` applies, which makes dry runs a matter of
  not committing.

## Target model

```
                    ┌───────────── source tree ─────────────┐
 agent tools ──────▶│ manifest/ shared/ backend/ client/     │
 ryot plugin push ─▶│ messages/  (workspace draft, revision- │
 archive upload ───▶│ fenced, owner-scoped)                  │
                    └──────────────────┬────────────────────┘
                                       │ server build (compiler workers + sandboxed declaration)
                                       ▼
                    draft revision ── preview (read-only) / dry-run operations
                                       │ activate: authority diff → approve if grown
                                       ▼
                    active revision ── installation ── runs in per-user sandbox
                                       │
                                       ▼
                    export ── source archive ── install elsewhere (rebuilt from source)
```

## Risks

- **Server load.** Full plugin builds are heavier than page compiles. Builds use the existing
  supervised worker pool with per-user concurrency limits; only system plugins skip them, using
  their shipped build cache.
- **Sandboxed declaration extraction** is new machinery and the riskiest piece of phase 1.
- **Agent ergonomics.** The manifest schema is large
  ([`manifest.ts`](../../../packages/contract/src/modules/plugins/manifest.ts)). Templates, precise
  diagnostics and task-oriented docs matter as much as the tools.
- **Prompt injection.** An agent reading untrusted content may try to grow authority. D6 exists for
  this; the authority projection must be complete.
- **Data loss from breaking changes (D10).** The approval must show accurate counts, and removal must
  run in the activation transaction so a failed activation removes nothing.
