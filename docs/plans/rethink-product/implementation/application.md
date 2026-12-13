# One application across Media and Fitness

[Working order](../implementation-plan.md) · [Application choices](../target-architecture.md#application-choices)

Build on W2's persisted choices and W3's Home. The person should be able to select
Movies, Books, Workouts and Measurements, then forget which plugin provides each one.

## A1. Resolve an arrangement

1. Extend the contribution used for the weight action to a tracker with stable page,
   action, summary and search references. Start with [Media](../../../../plugins/media/manifest/plugin.ts)
   and [Fitness](../../../../plugins/fitness/manifest/plugin.ts). Map all remaining shipped
   destinations before removing the old navigation. Keep authorized private plugin routes
   reachable even when they have no suggested tracker.
2. Resolve contributions and placement choices in the backend against one authorized
   catalog reading. Keep the account's current installation separate from an
   application's choice to display a page. Return a problem for an unavailable target
   without discarding its position or blocking unrelated pages.
3. Extend the W2 snapshot one section at a time. Preserve the difference between untouched
   defaults, a custom ordered selection and an explicit empty selection. Track which
   references the tracker added. Removing it leaves a separately added shortcut or list
   intact. A saved query and a hand-picked collection can both be named destinations.
4. Derive startup, navigation, Home, search sources, quick actions and recents from this
   resolution. Give a person an explicit wider search. A direct link still checks
   authority, opens an available item and returns to the caller's place without adding it.

Test with two arrangements and a neutral plugin contributing two trackers. Hide one,
add a shortcut twice with different presets, change a suggested label, remove a default,
reorder the other arrangement and replace an installation. Check each surface and the
restored account. A name match cannot retarget a stored reference.

## A2. Switch the shell

Ship the [legacy preference translation](upgrade.md#u3-translate-choices-before-retiring-the-old-mapping)
and the new navigation writer together. Avoid two sources of truth for the same choice.

### Separate presentation from execution

Today [installation visibility](../../../../kernel/backend/src/schema/tables/core.ts#L346)
affects the [SQL catalog](../../../../kernel/backend/src/platform/db/user-catalog.ts#L299)
and [script execution](../../../../kernel/backend/src/modules/scripts/authorization/installation-gate.ts).
An edit to application navigation must never write operational configuration.

- Inventory each use of installation visibility, order and Home. Move presentation
  choices to the application. Keep execution enablement, initialization, configuration,
  quarantine and health on the installation. Preserve the prior execution decision
  wherever a stored value previously disabled execution. Never silently resume a service.
- Change the [catalog reader](../../../../kernel/backend/src/modules/definitions/catalog.ts),
  SQL views, [installation service](../../../../kernel/backend/src/modules/plugins/installations/service.ts),
  execution checks and [backup defaults](../../../../kernel/backend/src/modules/backups/installation-state.ts)
  consistently. Distinguish per-view presentation from installation state. Remove the
  last-visible-workspace requirement. Verify a disabled installation still cannot execute.
- Replace the [root redirect](../../../../kernel/client/src/routes/_authenticated/route.tsx)
  and [empty route](../../../../kernel/client/src/routes/_authenticated/index.tsx) with
  Home. Retire the remembered workspace and switcher. Keep route and deep-link coverage
  for views, items, collections, notifications and plugin screens.

### Make it useful on a phone

Offer shipped defaults, a short interest selection and an empty start without a prompt.
An empty account can reach Settings, History and Add tracker. A selected tracker exposes
its first useful action and relevant import. Give Home and quick capture a direct path
without opening the drawer. Keep the full workout editor and its return behavior intact.

Replace the [navigation editor](../../../../kernel/client/src/modules/shell/navigation-editor/service.ts)
with a single checked save. Expose reorder, add, remove and reset in context. Reflect the
same choices on desktop, in the [command center](../../../../kernel/client/src/modules/command-center/model.ts)
and on resume. Sync meaningful preferences, such as a page's chosen sort order. Keep
scroll position and interrupted input local. Preserve dirty forms when an update arrives.

Add one bounded summary from each domain, such as the current book and most recent workout.
Use declared queries and host-rendered controls. Test independent failure, long titles,
no activity and a missing capability. A failed summary leaves the weight action usable.

**Done when** the [navigation](../../../../e2e/src/browser/application-navigation.test.ts)
and [customization](../../../../e2e/src/browser/customize-sidebar.test.ts) coverage has
been rewritten around tasks. Start a book and a workout from one Home. Hide Movies while
an import is running. Books, the import, its automation and a direct movie link still
work. An explicit operational pause has its own effect. Verify on a second device with
AI off. Remove obsolete endpoints, copy, local preferences and tests with the cutover.

## A3. Make the same edit through Ryo and MCP

Use the existing [agent catalog](../../../../kernel/backend/src/modules/agent-tools/README.md)
and its search and execute flow. Add typed capabilities for reading choices, previewing
changes, applying them and undoing the latest edit. Route manual edits through the same
services. Keep the server responsible for authorization and the final diff.

1. Build a canonical proposal from stable references, normalized choices, account, actor,
   affected revisions and consequences. Include the exact targets and any new access.
   Render the same proposal for the [Ryo confirmation](../../../../kernel/client/src/modules/assistant/approval.tsx)
   and [MCP](../../../../kernel/backend/src/modules/mcp/README.md). Use task language.
   Show what would disappear and what remains. Keep private samples local unless shared.
2. Bind confirmation to that payload. Reuse the [existing write gate](../../../../kernel/backend/src/modules/agent-tools/execution.ts)
   and W2 transaction. Recheck authority, affected revisions and target availability at
   commit. Preserve read-only, confirmation and delegated write policies. A client unable
   to obtain required confirmation can preview without committing. No write policy silently
   grants access to additional personal data.
3. Render structured previews without writes, external calls or dispatching rules.
   Reserve plugin trials for code development. A code change requires a separate activation.
   If activation succeeds and the subsequent edit conflicts, show both outcomes and let
   the person retry just the edit.
4. Update the [shared agent guidance](../../../../apps/docs/src/content/docs/agents/index.md)
   and [authoring guide](../../../../apps/docs/src/content/docs/plugins/authoring/copy-and-ui.md)
   when the capabilities exist. Teach agents to configure an existing action first and
   describe its consequences in the person's terms. Regenerate the embedded guidance
   and verify the topics available through `read_docs`. Add the diary example with D3.

**Adversarial cases.** Preview removing **Upcoming**, then attempt to add a search source
with the same approval. Revoke access during review. Approve on a stale phone. Retry after
a lost response. Assert zero changes for the first three and one revision for the last.
Check equivalent results through the [assistant](../../../../e2e/src/browser/assistant.test.ts)
and [MCP](../../../../e2e/src/api/kernel/mcp/mcp.test.ts). Compare the saved state and
authority exercised. Agent wording and the number of calls can vary.
