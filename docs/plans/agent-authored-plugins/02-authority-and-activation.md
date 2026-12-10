# Phase 2: Plugin Authority and Activation Approval

Read [00-overview.md](00-overview.md) first.

## Goal

Activating a plugin revision asks the user only when the revision grows what the plugin can do
(D6). The rule applies to every source: agent tools, `ryot plugin push` and archive uploads.

## Authority projection

`PluginAuthority` is a canonical, comparable projection of a built revision, derived from its
manifest and the statically analyzed script metadata:

| Dimension          | Source                                                                       |
| ------------------ | ---------------------------------------------------------------------------- |
| Outbound origins   | `httpOrigins`, OAuth providers, `server-url` settings                        |
| Schedules          | `crons`                                                                      |
| Reactions          | hooks, automations and their triggers, folds                                 |
| Writes             | operations (and their `auth`), item, event and relationship types written    |
| Data shape         | entity, event, relationship and signal schemas (via schema evolution diff)   |
| Ingestion          | providers, import sources, integration providers, `userBootstrap`            |
| Reach              | plugin dependencies and the exports they import                              |
| Host capabilities  | per-entry capabilities from script metadata                                  |

Authority grows when the new projection contains anything the approved projection does not, or when
a schema change is breaking. Removals, screen changes, bug fixes and new read-only queries do not
grow authority.

Each installation stores its approved projection and an authority revision. Activation compares the
candidate revision against it.

## Approval channels

| Initiator                         | Authority unchanged | Authority grows                                                                 |
| --------------------------------- | ------------------- | ------------------------------------------------------------------------------- |
| Ryo                               | Activates           | Ryo's in-app approval card shows the summary                                    |
| MCP, `confirm` credential         | Activates           | Form elicitation shows the summary                                              |
| MCP, `unattended` credential      | Activates           | Activation waits in Ryot as pending; the agent is told it is pending            |
| `ryot plugin push`, archive upload | Activates          | The plugin management screen shows the summary before activation                |
| `none` credential                 | Refused             | Refused                                                                         |

Pending activations appear in the plugin management screen and as a notification. Approving one
records the new approved projection; declining discards it. A pending activation is superseded by a
newer candidate for the same plugin.

## Summary copy

The summary is generated from the authority diff in task language, following the copy guide: "Will
reach `youtube.com`", "Runs every day at 09:00", "Adds the Episode item type", "Removes the
`rating` field from 312 Games". It never shows slugs, hashes or script names. Breaking schema
changes show their data impact.

## Breaking schema changes (D10)

Private plugin revisions are no longer limited to additive schema evolution; system plugins keep
today's rules. The schema evolution diff classifies each breaking change and counts the affected
rows for the approval summary:

| Change                              | Effect on activation                                           |
| ----------------------------------- | -------------------------------------------------------------- |
| Item, event or relationship type removed | Its items, events or relationships are deleted            |
| Property removed                    | The property is removed from every stored value                |
| Property type changed or enum narrowed | Values that no longer validate are removed                  |
| Required property added             | Refused unless the revision declares a default for existing rows |

Removal runs through `ChangeSets` inside the activation transaction, so a failed activation removes
nothing. Counts are recomputed at activation; if they grew since the summary was approved, the
activation returns to pending.

## Touched areas

- `kernel/backend/src/modules/plugins` (installations, packages/revision activation, new authority
  projection and pending activation state)
- `kernel/backend/src/modules/agent-tools`, `modules/mcp`, `modules/assistant` (approval routing)
- `kernel/backend/src/modules/notifications`
- `kernel/client/src/modules/plugins/management`, `modules/assistant/approval.tsx`
- `packages/contract` (authority, pending activation, summary schemas)

## Acceptance

- A revision that only changes client code activates from an `unattended` MCP call with no prompt.
- A revision that adds an origin or cron from an `unattended` MCP call stays pending until approved
  in Ryot, and runs nothing until then.
- A `confirm` MCP client sees one elicitation with the generated summary; declining leaves the
  previous revision active.
- Removing a property from a private plugin's item type shows the number of affected items, and
  after approval no stored value keeps that property.
- Archive uploads and pushes show the same summary before first activation.

## Out of scope

Authoring workspaces and dry runs (phase 3).
