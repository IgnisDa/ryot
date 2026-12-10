# Phase 2: Plugin Authority and Activation Approval

Read [00-overview.md](00-overview.md) first.

## Goal

Activating a plugin revision asks the user only when the revision grows what the plugin can do
(D6). The rule applies to every source: agent tools, `ryot plugin push`, archive uploads and
rebuilds after a Ryot upgrade.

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

Authority grows when the new projection contains anything the approved projection does not.
Removals, screen changes, bug fixes and new read-only queries do not grow authority. A breaking
schema change is listed separately as data impact, and also needs approval.

The approved projection is the active revision's projection, recomputed with the current code each
time from its stored manifest and script metadata. Nothing is stored: no projection and no authority
revision. Revisions are immutable, so the active revision ID fences an approval. A first install, or
an active revision this release cannot read, is an empty base. Removing an origin and adding it back
later needs approval again.

## Approval channels

"Approval in Ryot" means a first-party credential (`isFirstPartyCredential`). A browser session and
an `unattended` API key have the same write access, so only that check tells them apart.

| Initiator                                   | Authority unchanged, no data impact | Authority grows or data impact                                                        |
| ------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------- |
| Archive upload in the Ryot app              | Activates                           | The wizard shows the review and sends `approved`; a stale approval answers 409        |
| `ryot plugin push`, other credentials       | Activates                           | Waits in Ryot as pending; the CLI prints that it waits for approval in Ryot           |
| Rebuild after a Ryot upgrade                | Activates                           | Waits in Ryot as pending, with source `rebuild`; this is not a rebuild failure        |
| Ryo (phase 3)                               | Activates                           | Ryo's in-app approval card shows the review                                           |
| MCP, `confirm` credential (phase 3)         | Activates                           | Form elicitation shows the review                                                     |
| MCP, `unattended` credential (phase 3)      | Activates                           | Waits in Ryot as pending; the agent is told it is pending                             |
| `none` credential                           | Refused                             | Refused                                                                               |

Phase 2 ships the server API: staging returns `active` or `pending`, with approve and decline
endpoints. The Ryo and MCP wiring arrives in phase 3.

The Ryot app approves in the wizard through `approved`, an echo of the review it showed. The server
activates only if the review it recomputes at commit time is covered: the same items, each count no
higher. The app never creates pending rows. A non-first-party install or update that supplies
configuration and grows authority is refused with `approval-in-ryot-required`, so pending rows never
hold configuration.

A pending activation is stored as an inactive revision plus one `plugin_pending_activation` row per
plugin, with its source (`install`, `update`, `push` or `rebuild`), the revision it was reviewed
against, the review and a `reviewRevision`. A first install has a `pending` plugin and no active
revision, so it runs nothing. A newer candidate for the same plugin supersedes the row. Pending
activations are not backed up, and restoring a package discards any activation pending over its
plugin.

Pending activations appear under **Waiting for approval** in the plugin management screen and as a
notification. The notification is a kernel `message` whose plugin name is a string argument
rendered in the source locale. It is admitted once, when the pending row is created, under the
source key `plugin-activation:<pendingId>`, so that key's content never changes; a superseding
candidate updates the row silently. Only a first-party credential may decide, through
`POST /plugins/pending-activations/:id/approve {reviewRevision}` and
`DELETE /plugins/pending-activations/:id/:reviewRevision`. Both are fenced on the `reviewRevision`;
approval is also fenced on the active revision the candidate was reviewed against and re-runs the
cross-plugin definition validation that staging runs. Declining discards the candidate; a
plugin that was only pending becomes inactive.

The rebuild job skips plugins with a pending activation. Declining a pending `rebuild` records the
current release as the plugin's failed rebuild, so the job doesn't stage it again and the plugin shows
"Needs updating". Approving any pending activation, and declining one that is not a rebuild, queue
the rebuild job when the plugin's active revision was built for another release.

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
| Values removed from a required property without a default | Refused, since the rows would fail validation on their next write |

Still refused: schema rule, unknown-key, merge identity, relationship endpoint and provider root
changes, and removed providers, integration providers, exports and operations that something still
references. An impact above 50,000 affected rows is refused with `data-impact-too-large`. Stored user
settings that no longer validate are dropped and shown as one summary line.

Removal runs through a kernel-only `retirements` part of a `ChangeSets` commit whose precondition
activates the revision, so the commit transaction is the activation transaction and a failed
activation removes nothing. Counts are recomputed in the precondition's `check`; if they grew since
the review was approved, the activation returns to pending with a new `reviewRevision`.

## Touched areas

- `kernel/backend/src/modules/plugins` (installations, packages/revision activation, new authority
  projection and pending activation state)
- `kernel/backend/src/modules/agent-tools`, `modules/mcp`, `modules/assistant` (approval routing, phase 3)
- `kernel/backend/src/modules/notifications`
- `kernel/client/src/modules/plugins/management`; `modules/assistant/approval.tsx` (phase 3)
- `packages/contract` (authority, pending activation, summary schemas)

## Acceptance

- A revision that only changes client code activates from an `unattended` push with no prompt.
- A revision that adds an origin or cron from an `unattended` push stays pending until approved in
  Ryot, and runs nothing until then.
- A rebuild that grows authority stays pending and is not retried; declining it marks the plugin as
  needing an update.
- Removing a property from a private plugin's item type shows the number of affected items, and
  after approval no stored value keeps that property.
- Archive uploads show the same review before first activation, and pushes show it under
  **Waiting for approval**.
- Phase 3: the same rules hold for MCP; a `confirm` MCP client sees one elicitation with the review,
  and declining leaves the previous revision active.

## Out of scope

Authoring workspaces and dry runs (phase 3).
