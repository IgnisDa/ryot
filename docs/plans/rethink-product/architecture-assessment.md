# Can the current Ryot support a personal application?

**Yes, with two changes to what Ryot treats as independent.** A person must be able to
rearrange their application without changing which services run. They must also be able
to replace a screen, a tracker or its code without losing the facts they recorded with it.
Today a sidebar edit can stop a plugin from running, and an approved plugin revision can
remove stored values. Those are the most consequential gaps in the [product specification](specification.md).

Keep the running v11 system. Replace the workspace model people navigate, give ordinary
customizations a representation Ryot can understand and edit, and keep Media and Fitness
responsible for what their records mean. **Start with the Log weight shortcut.** One input on Home can
prove that a built-in action works in a new context, survives a retry, appears on another
device and can be removed without touching the reading.

The original assessment compared the [six proposed scenarios](specification.md#proposed-v11-scope)
with the repository at `f38a7aca58`. It combined source and test inspection with small
in-memory runs on synthetic records. The subsequent [tracker investigation](tracker-definitions.md)
used disposable PostgreSQL databases to check writes, merges, access and schema removal.
The recommendations below reflect both rounds of evidence. The v10 upgrade, full backup
restore, notification delivery, agent sessions and device interactions remain unverified.

## What to keep, change and retire

| Area | Recommendation | Reason |
| --- | --- | --- |
| Account and history | Keep entities, events, relationships, domain operations and calculated values. Add independently recoverable personal fields. | An item, a visit to it and a conclusion about those visits have different lifetimes. |
| Media and Fitness | Keep maintained integrations, imports, editors and domain rules. Expose smaller reusable actions and summaries. | A shortcut should inherit fixes to measurement validation without copying the Fitness screen. |
| Navigation | Retire the plugin workspace as the root of the everyday experience. Store the person's choices per application. | Movies and Books can appear separately. Workouts and readings can appear together. |
| Saved views and collections | Keep validated queries, renderers and named memberships. Remove the requirement to organize navigation by their storage type. | A manually chosen Movie night list and a query for unread books can sit side by side. |
| Tracker creation | Make ordinary records, repeatable events, forms and lists editable as structured definitions. Keep private plugin source for specialized work. | A person can hide an input or change a default without asking a model to rewrite React. |
| Execution and recovery | Keep the sandbox, authorizations, build service and draft reviews. Separate presentation undo, code recovery and record deletion. | Each has different consequences for history, permissions and work already performed. |

Two alternatives cost more than they buy. Forking the shipped plugins for each account
would make every provider fix a merge into private code. Replacing them with a universal
database builder would require rediscovering rules such as [how progress completes a
title](../../../plugins/media/README.md#L882) and how a live workout is recorded. The
useful boundary is the operation the domain promises to perform. The application chooses
where to offer it and which supported defaults to supply.

## One application today, two arrangements over the same history

### 1. Start without AI

The [authenticated route](../../../kernel/client/src/routes/_authenticated/route.tsx)
chooses a workspace. The [sidebar](../../../kernel/client/src/modules/shell/sidebar-sections.ts)
groups views by installation. [Search](../../../kernel/client/src/modules/command-center/model.ts)
independently enumerates destinations, collections, eligible library searches and actions.
Changing the sidebar alone leaves the rest of the experience inconsistent.

I used a synthetic catalog with two ready installations and four views.

| Operation | Observed result |
| --- | --- |
| Resolve each sidebar with `sidebarSections` | Home, Movies and Books in one. Home, Workouts and Measurements in the other. |
| Hide both in [`toggleCustomizeItem`](../../../kernel/client/src/modules/shell/customize/customize-state.ts) | The second change was refused. There must be a visible workspace. |
| Save Books first in one draft and Movies first in another with [`buildCustomizePlan`](../../../kernel/client/src/modules/shell/customize/customize-plan.ts) | Opposite orders targeted the same installation and view references. Neither request identifies an arrangement. |
| Toggle only `isHidden` on a ready installation in [`installationExecutionGate`](../../../kernel/backend/src/modules/scripts/authorization/installation-gate.ts) | Ordinary execution went from allowed to refused. |

The collision is also present in storage. [Installations](../../../kernel/backend/src/schema/tables/core.ts#L346)
hold order, visibility, Home and settings. [View overrides](../../../kernel/backend/src/schema/tables/views.ts)
are scoped to the person and definition. The [backend catalog](../../../kernel/backend/src/platform/db/user-catalog.ts#L299)
uses installation visibility to decide which definitions and operations are effective.
Import sources and integration providers depend on that catalog. Reusing this switch to
hide Movies could affect Books too.

**Give each placement its own identity.** Let one application reference the same action twice
with different presets. Persist ordered destinations, Home content, shortcuts and ordinary
search scope together. Keep connections, permissions, operational enablement, units and
records on the account. Preserve a person's explicit removals when defaults change. Replace
the [sequence of customization writes](../../../kernel/client/src/modules/shell/customize/service.ts)
with one atomic edit that can be undone. If another device has changed the same choice,
show the conflict before overwriting it.

- Use this arrangement for startup, navigation, actions, search and recents. The four
  selected interests should be reachable from the same Home. An empty Home offers an
  available tracker. A failed contribution leaves the other choices usable.
- Keep [typed page targets](../../../packages/contract/src/modules/pages/schemas.ts) and
  direct links. A wider search or a notification can open an authorized hidden record.
  Back returns to the original context. Opening a link never changes the person's choices.
- Reuse [saved view definitions](../../../kernel/backend/src/modules/saved-views/README.md)
  and [collection membership](../../../kernel/backend/src/modules/collections/README.md).
  Removing a destination leaves both available. Pausing a service is a separate action with
  its effect explained.

**Proof still required.** Persist two arrangements in a test account without building a
switcher. Put a weight shortcut in Personal and the full form in Gym. Change order, hide
Fitness and reset Personal. Gym's choices must be unchanged, one reading must be visible
through both, and an enabled import must still run. Repeat after restoring the account and
updating a shipped default. The present storage model fails the independence requirement.

### 2. Upgrade a v10 account

Retain the migration machinery. [Legacy preferences](../../../apps/server/src/migrations/saved-view-mapping.ts)
map to specific built-in views. Changing their identifiers or removing them affects
[startup migration](../../../apps/server/src/migrations/migrate-data.ts#L272). Translate
the original intent into application choices while those mappings are known. Preserve
explicit choices before inferring interests from activity.

The [history handoff](../../../apps/server/src/migrations/README.md#history-handoff) can
stage an unmatched episode for a later Media import. Its eventual outcome is in a different
report. The [restart test](../../../apps/server/src/migrations/history-handoff.integration.test.ts)
covers admission of that work. A successful handoff alone tells the person very little.

Give each person a reconciliation of their own source records. Count each once as transferred,
pending, needing attention or omitted. Link a pending episode to its eventual record or reason
for failure. Reconcile known titles, workout sets, times and units, then log another entry.
Keep the [operator's recovery procedure](../../../apps/docs/src/content/docs/self-hosting/upgrading/index.mdx)
separate from the person's report.

### 3. Change a built-in action

The [measurement dialog](../../../plugins/fitness/client/measurements/log-measurement-dialog.tsx)
starts with pinned metrics or the first available metric. Changing those pins to implement
a shortcut would also change the full form. Fitness already owns the
[write operation](../../../plugins/fitness/backend/operations/measurement-reading-log.sandbox.ts)
and [submission logic](../../../plugins/fitness/client/measurements/mutations.ts).

Expose a reusable logging action that accepts a specific metric. Ryot renders the quick form.
Fitness resolves the metric, supplies the unit and validates the submission. Extend the
existing [retry path](../../../kernel/client/src/modules/background-submissions/service.ts)
to preserve interrupted input and the identity of a pending write.
If the metric is gone, offer to choose another. Never silently log against the first one.
Keep the entered value on failure and return to the same place on success. Verify a retried
submission produces one reading, a correction appears in both contexts, and undo removes
only the shortcut.

The [Media](../../../plugins/media/manifest/plugin.ts#L484) and
[Fitness](../../../plugins/fitness/manifest/plugin.ts#L152) Home screens are whole pages.
For smaller summaries, reuse the [Analytics section resolution](../../../kernel/backend/src/modules/pages/preparation/README.md)
pattern for declared contributions, dependency checks and individual failures. Analytics
loads one selected section at a time and contributors share a JavaScript environment.
That offers no isolation between arbitrary interactive widgets. Start with summaries drawn
by Ryot and keep specialized editors for interactions such as a live workout.

## Creating, questioning and recovering a tracker

### 4. Add a restaurant tracker in a few prompts

The completed [agent tools](../../../kernel/backend/src/modules/agent-tools/README.md)
already give Ryo and MCP a common catalog, private source drafts, server builds, trials and
approval. Retain them. The [tracker template](../../../packages/plugin-templates/README.md)
is a complete source tree. It can express a restaurant diary, but a subsequent manual edit
requires Ryot to know which inputs, lists and defaults the author intended to expose.

Make the simplest tracker a set of definitions that Ryot can validate, render and edit
without inspecting source code. Reuse the existing schema, query, operation and renderer
contracts. A tracker can combine several plugins, and several trackers can use one plugin.
Creating a tracker should require neither a new execution environment nor a new installation
for every account that uses the underlying capability.

The [comparison of three approaches](tracker-definitions.md#three-ways-to-build-the-diary)
found that script-free plugins can record visits. Existing broad queries and destructive
schema changes make ownership decisive. Use account-owned declarations, shared field
validators and private records for the diary.

| Request | Change Ryot should propose | What must survive |
| --- | --- | --- |
| “Track restaurants, what I ordered and whether I'd go back.” | Create a place and repeatable visits. Put order and return preference on each visit. Offer a place list, visit history and a log action. | Two visits on the same date remain distinct. |
| “Show my last order when I come back.” | Read the previous visit for this place and show its order above the new input. | Earlier orders stay unchanged. The new visit starts blank. |
| “Hide that hint.” | Remove the hint from this form by hand. | The visit history, query and other forms still work with AI off. |

Test the first two requests through Ryo and MCP on equivalent accounts. Compare saved
behavior, permissions and recovery. The generated text and number of tool calls can vary.
Use custom code for genuinely new behavior. Keep unrelated choices editable by hand even
when the tracker includes a bespoke screen.

**A safe preview needs a narrower contract.** [`plugin_try`](../../../apps/docs/src/content/docs/plugins/authoring/with-agents.md#try-actions-and-queries)
discards proposed writes, reads real data, can make already-authorized HTTP calls and skips
the draft's own policies. A trial cannot certify an interactive preview. Render an isolated
draft with local input, block external effects and show exactly what would be shared before
any [screen capture](../../../packages/plugin-client-sdk/src/bridge/capture.ts) or record
goes to a model. Approval must identify scope, new access, recurring behavior and data loss.

Apply the [interface standard](specification.md#interface-standard) through the default
components and examples. The [repository rules](../../../ci/oxlint/ryot-plugin.mjs) and
[agent build checks](../../../packages/plugin-build/plugin-lint.json) differ. Align
mechanical checks where useful. Review tasks on a phone and with a keyboard as well.
With a long history, the restaurant and last order should appear before secondary filters.
A failed save keeps the typed order available. A successful build proves neither.

### 5. Ask across trackers

[Media](../../../plugins/media/manifest/queries.ts) exposes dated activity and rankings.
[Fitness](../../../plugins/fitness/manifest/queries.ts) exposes workouts and trends. Use
those domain definitions and return inspectable supporting records for the same period.
An aggregate alone cannot tell someone which viewing or workout contributed.

I ran the [calendar helpers](../../../packages/contract/src/modules/analytics/calendar.ts)
with weeks starting Monday. The instant `2026-11-01T20:00Z` belongs to the week starting
26 October in UTC and 2 November in Kolkata. A date-only 1 November stays 1 November in
both. Grouping by the server's date would change the answer.

For the two-week example, count distinct workouts by recorded start, use Media's dated
book completions and apply the account's week start and time zone to both. Interpret
“three times” as exactly three and say so. Follow all result pages. Return only the first
book with the week boundaries and links to the completion and three workouts. Disclose
unknown dates, pending calculations or incomplete access. The same entries should open
in a filterable history without AI. Run the question with read-only authority.

### 6. Recover after a bad edit

Three failures require different responses.

| Failure | Current protection | Missing guarantee |
| --- | --- | --- |
| A draft fails to build | [Draft revisions](../../../kernel/backend/src/modules/plugins/README.md#draft-revisions) separate work in progress from active code. | Offer the new destination only after a successful, separately reviewed activation. |
| An active screen crashes or a dependency changes | The [frame host](../../../kernel/client/src/modules/pages/runtime/iframe-host.tsx) can retry. [Dependency updates](../../../kernel/backend/src/modules/plugins/README.md#L487) can change behavior without rebuilding dependents. | Recover outside the failed frame using current permissions and a supported form or readable history. |
| A change removes a field or record type | [Activation review](../../../kernel/backend/src/modules/plugins/README.md#L347) can count and approve stripping values or deleting rows. | Ordinary customization must preserve data. Require a separate, explicit destructive operation to erase it. |

Today [uninstall](../../../apps/docs/src/content/docs/plugins/installing.mdx#uninstall-a-plugin)
is blocked while records or other dependencies remain. Keep that protection. Removing a
tracker from an application should only detach its presentation. The account must retain
enough information to read and export the records independently of its custom interface
and [authoring entitlement](../../../apps/docs/src/content/docs/self-hosting/pro-key.mdx).

Offer a basic form only when it can invoke the same authorized operation and honor its validation.
Otherwise explain why writing is unavailable and offer recovery. Never invent a generic
write that bypasses the domain. Verify with entries made both before and after the edit,
then recover, log again and check for duplicates.

A [backup](../../../kernel/backend/src/modules/backups/README.md) restores into a clean
account. Using it as undo would put newer entries at risk. Likewise a [publication](../../../kernel/backend/src/modules/publications/README.md)
serves selected data. Neither is a tracker template. Keep sharing out of v11. Future
templates need a separate review of defaults, embedded personal values, credentials,
connections and external destinations before the recipient can enable behavior.

## How far personal fields and rules should go in v11

**Support typed fields on items and durable occurrences, plus a calculated date based
on the latest matching entry.** Keep existing domain automations. Defer new reminder
delivery, arbitrary triggers, external actions, automatic field conversions and changes
to the meaning of shipped fields.

### What the two-viewing experiment established

I used two distinct viewing IDs, A and B, for 1 November 2026. Only A had **Watched with**
set to Maya. I represented the companion as a separate note with typed title and event
references, then exercised the following functions independently.

| Step | Observation | Limit |
| --- | --- | --- |
| Inspect a direct edit and a linked note | [`changeSetReferences`](../../../kernel/backend/src/modules/changes/authority.ts) sees the viewing as a write target for the edit. For the note it sees the diary entity. [`eventPropertyReferences`](../../../kernel/backend/src/modules/events/event-references.ts) recognizes the typed link to A and ignores an ordinary string. | These checks alone grant no permission to read or annotate another plugin's records. |
| Correct A to 4 November, leave B on 1 November and merge titles | [`rewriteEntityProperties`](../../../kernel/backend/src/modules/entities/user-data/planning.ts#L171) changed the title reference and kept A. Given A's dates, [`signalScheduleNextDue`](../../../kernel/backend/src/modules/signal-schedules/worker.ts) moved the UTC due date from 15 to 18 November. | I selected A and supplied the date. The helpers did not find the latest shared viewing, commit a merge or schedule delivery. |
| Send the same source value through [`runMediaImportBatch`](../../../plugins/media/backend/imports/batch.ts#L323) twice in manual run A and once in run B | With a recording workflow and input `watch-1`, the resulting `sourceRun` values were `A:watch-1`, `A:watch-1` and `B:watch-1`. | The run namespace distinguishes retries from a fresh import. This does not establish how many rows were persisted. |
| Supply a restore map to [`rewriteEventReferences`](../../../kernel/backend/src/modules/backups/archive/references.ts#L535) | With both targets, Maya pointed to the restored A. Omitting A preserved Maya but dropped the link. B never inherited it. | A generic optional reference can lose the association. The person needs to know when that happened. |

### What the experiment changes

1. **Protect the original event.** The [Media editor](../../../plugins/media/README.md#L626)
   rejects undeclared properties. Keep the [ownership check](../../../kernel/backend/src/modules/changes/service.ts#L721).
   Give account-owned annotations an explicit, authorized way to target a durable item or
   occurrence. A calculated completion can be replaced during recomputation. Require a
   stable underlying target before offering a personal field there. Keep calculations in
   [derived state](../../../kernel/backend/src/modules/derived-values/README.md).
2. **Keep field identity independent of labels and forms.** Start with text, numbers, dates,
   yes/no, single and multiple choices, and ratings. Renaming or hiding a field keeps
   every value readable in history. Reusing “Watched with” for a contact picker requires a
   separate field or an explicit conversion. Keep unresolved annotations visible for repair
   without guessing a match.
3. **Distinguish source identity from execution identity.** Where available, retain the
   source account, record type and stable upstream occurrence key across runs, title merges
   and restore. A repeated unchanged source must preserve the correction and Maya. Present
   conflicting edits or ambiguous matches for review. Never infer identity from title and
   date or assume every [source run](../../../plugins/media/README.md#L937) is one viewing.
4. **Explain deletion and reimport.** Today [deleting a target clears typed
   links](../../../kernel/backend/src/modules/events/README.md#event-references) and
   [clearing history](../../../kernel/backend/src/modules/entities/user-data/README.md)
   leaves future imports enabled. Warn when an occurrence may return. A future exclusion
   option would require a stable source key and consent to retain it.
   Show affected annotations and let the person keep detached notes or explicitly erase
   them. A later import must never silently attach a detached note.
5. **Recalculate from surviving facts.** A [fixed reminder](../../../kernel/backend/src/modules/reminders/README.md)
   cannot follow a correction on its own. [Signal schedules](../../../kernel/backend/src/modules/signal-schedules/README.md)
   already support date offsets and occurrence-based delivery. Their queries have restricted
   inputs and the delivery ledger expires after 30 days. Hiding a field leaves the date
   intact. Deleting A leaves no shared viewing in this example, so the date disappears.
   [Delivery needs a separate recovery decision](target-architecture.md#calculate-the-date-first).

**Required end-to-end proof.** Run the same case through the real write, merge, import and
backup paths. Reimport a stable source occurrence in a new run and assert exactly two
viewings. Restore, hide the field and open A in history. Maya must still be visible on A
alone. Check that the calculated date is 18 November. Delete A and repeat the import.
Verify the old answer never moves to B or a returning record. Include a second account
that cannot read or attach a note to either viewing and an existing live publication that
cannot see the new information.

## Where to spend the next design effort

Start the technical design with the **weight shortcut and two arrangements**. Define how
the application finds an action, saves its own choices, applies a change across devices
and recovers when the target disappears. Require the same edit to work by hand and through
the agent catalog. This is small enough to expose ownership mistakes before changing every
screen. It needs no app switcher, layout builder or new plugin runtime.

Use **the two viewings** to settle history ownership before committing to a field format.
Use **the restaurant diary** to see whether the same contracts let a person add a tracker
without maintaining code. A design that requires a private fork of Fitness, a second copy
of a viewing or source edits to hide an input has failed one of these tests. Revise that
boundary before expanding the feature set.
