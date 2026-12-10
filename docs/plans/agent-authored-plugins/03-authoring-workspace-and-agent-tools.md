# Phase 3: Authoring Workspace and Agent Tools

Read [00-overview.md](00-overview.md) first.

## Goal

Ryo and MCP agents author private plugins end to end on the server: create, edit, build, preview,
dry-run and activate. The machinery generalizes page authoring.

## Workspace

Each authored private plugin has one owner-scoped workspace row holding the draft source tree.
It carries over page authoring's proven rules
([page authoring README](../../../kernel/backend/src/modules/pages/authoring/README.md)):

- `draftRevision` fencing: every edit supplies `expectedDraftRevision` and increments it.
- Origin tracking (`user` or `assistant`); assistant edits record their origin.
- Builds run outside transactions and record their result only if the draft revision is unchanged.
- Idempotency keys for create, edit, build, activate and delete.
- The draft source is the plugin's editable source of truth. Activating stores an immutable revision
  (phase 1) whose source equals the built draft.

`ryot plugin push` (phase 1) writes the pushed tree into the same workspace, so terminal and agent
authoring share one draft and history.

## Package identity (D12)

The account stores one publisher name, chosen the first time the user authors or pushes a plugin and
defaulting to their account name. `plugin_create` names the package `<publisher>/<name>`; a push
whose package ID uses another publisher is refused. The publisher must not be a reserved system
publisher.

## Agent tools

These replace `page_read`, `page_edit`, `page_write` and `page_publish` in the fixed agent tool
surface shared by Ryo and MCP.

| Tool              | Approval     | Behavior                                                                                 |
| ----------------- | ------------ | ---------------------------------------------------------------------------------------- |
| `plugin_create`   | none         | Creates a workspace from a template (blank, tracker, page)                               |
| `plugin_read`     | none         | Summarizes a workspace or reads one file as numbered lines                               |
| `plugin_edit`     | none         | Applies text edits to draft files and builds                                             |
| `plugin_write`    | none         | Creates or replaces draft files and builds                                               |
| `plugin_try`      | per D7       | Dry-runs an operation against the draft and returns its output and change set summary    |
| `plugin_activate` | per phase 2  | Activates the built draft, routing authority growth to approval                          |

Every build returns phase 1's structured diagnostics, so the agent can iterate without the user.
Write tools stay hidden for `none` credentials and demo accounts, matching today's page tools.

## Draft builds and previews

- A successful build stores a draft revision: built, validated and executable for previews and dry
  runs, but not active. Draft revisions are collected when superseded or discarded.
- Draft screens render in the existing read-only preview frame: queries run read-only and write
  calls are refused, as page previews do today.

## Device storage

Plugin screens run in iframes sandboxed without `allow-same-origin`, so browser storage is
unavailable to them; a beta tester's agent tried to cache results and remember filters on the
device and silently lost both on mobile.

- The client SDK gains `useDeviceStorage({ key, schema })`, bridged to the kernel client, which
  stores values in its own origin namespaced by user and plugin.
- It is for per-device conveniences and caches only: never synced, bounded per plugin, cleared on
  sign-out, and allowed in previews without counting as a write. Synced state stays in plugin
  storage and item types.

## Dry runs (D7)

`plugin_try` runs an operation script of the draft revision through the normal operation path with
commit disabled: the change set is validated as `ChangeSets.commit` would validate it and returned
as a summary instead of being applied. Host calls with durable side effects (storage writes,
notifications, scheduling) are refused during a dry run. Outbound HTTP calls still happen, within
the draft's declared origins. Dry runs never grow authority, so they need no approval beyond the
credential's read access to the draft.

## Agent documentation

- `read_docs` serves task-oriented plugin authoring topics generated from
  `apps/docs/src/content/docs/plugins`, including the copy and UI guide, alongside the existing
  `execute` topic and generated SDK reference.
- Templates cover the common shapes: an item type with a log action and a list view; a screen over
  existing data; a provider that fetches from an outside API.

## Kernel client

The plugin management screen lists authored plugins with their draft and active state, pending
activations (phase 2) and a read-only source view. Editing happens through agents or the CLI; there is
no in-app code editor.

## Touched areas

- `kernel/backend/src/modules/plugins` (workspace repository and service, draft revisions)
- `kernel/backend/src/modules/agent-tools` (tools, docs topics), `modules/mcp`, `modules/assistant`
- `kernel/backend/src/modules/plugins/operations` (dry-run path), `modules/changes` (validate-only
  commit), `modules/scripts` (dry-run host restrictions)
- `kernel/client/src/modules/plugins/management`, the plugin iframe bridge (device storage)
- `packages/plugin-client-contract` and `packages/plugin-client-sdk` (device storage)
- `packages/contract/src/schema/agent-tool`

## Acceptance

- From a fresh account, Ryo builds and activates a plugin with an `episode` item type, a provider
  that fetches an episode list, a fold for progress and a screen, with no terminal involved.
- The same flow works over MCP with a `confirm` credential.
- An edit racing another edit fails with a stale-revision error instead of overwriting.
- `plugin_try` returns a change set summary and leaves no rows behind.
- `ryot plugin push` followed by `plugin_edit` edits the pushed source.
- A screen's device storage survives a reload in a mobile browser and is gone after sign-out.

## Out of scope

Removing pages (phase 4), export and dependency typing (phase 5).
