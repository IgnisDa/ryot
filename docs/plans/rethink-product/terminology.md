# Ryot terminology

These are the names for the [product](specification.md) and its
[target architecture](target-architecture.md). The [assessment](architecture-assessment.md)
uses the names in the implementation it examined.

## Words people see

Lead with what the person tracks. A reader sees **Books**, **Reading now** and **Log pages**.
Someone planning a night in sees **Movie night**. Neither needs to know how the page was built.

| Word | Meaning | Example |
| --- | --- | --- |
| Account | The person's history, settings, connections and permissions | Both of my viewing diaries belong to me. |
| Application | One arrangement of Home, pages, actions and search over an account | Personal and Gym can show the same workout. |
| Tracker | What someone tracks, how they record and review it, and the rules they use | Books, Measurements or a restaurant diary |
| Item | A thing the person tracks | A restaurant |
| Entry | One record of what happened | A visit to that restaurant |
| History | The person's entries across trackers | All visits and workouts last month |
| Page | A place the person can open | Places to revisit |
| Action | Something the person can do | Log measurements |
| Shortcut | An action set up for a particular task | Log weight |
| Field | A value someone can record | What I ordered |
| Rule | What should happen automatically and when | Remind me two weeks after our last movie together. |

Use **tracker** when choosing or creating one. Use the person's own names everywhere else.
Keep **application** implicit while everyone has one. Use **item** and **entry** when a
screen spans trackers. On a restaurant page, say **restaurant** and **visit**.

Be precise about consequences. **Remove from Home** changes where a shortcut appears.
**Pause reminders** changes future behavior. **Delete visit** erases a record. Explain
what happens to related notes and future imports before a destructive action.

## Names in the architecture

**An application arranges, a tracker describes, and a plugin supplies executable behavior.**
Each can change independently. Media can contribute both Books and Movies. A reading
tracker can use Media, personal fields and a timer from another plugin. A restaurant
diary can use built-in forms without installing custom code.

| Name | Boundary |
| --- | --- |
| `Application`, `ApplicationId` | One account's presentation choices. The ID scopes those choices and never grants access to records. |
| `TrackerDefinition` | A reusable description of the types, pages, actions and rules that belong together. Several trackers can refer to the same types. |
| Personal type | An account's definition of an item or entry, such as Restaurant or Visit. Its identity survives renaming, and it specifies which items can receive an entry. |
| `Destination` | A named place in navigation that points to a page. Removing it leaves the target intact. |
| `ActionDefinition` | How to start an interaction, which inputs can be configured and which operation handles submission. |
| `ActionPreset` | The choices for one shortcut. Two shortcuts can start the same action with different defaults. |
| `PersonalField` | An account-owned field with a stable identity, type and target. A form decides whether to show it. |
| `HistoryEntry` | A readable account of one occurrence, with references to the facts behind it. |

Keep the distinctions that matter when implementing these concepts.

- **Entity, event and relationship** describe existing domain storage. The [personal tracker design](tracker-definitions.md#smallest-design-i-would-take-forward)
  proposes separate private records for new account-defined types. A [measurement submission](../../../plugins/fitness/backend/operations/measurement-reading-log.sandbox.ts)
  can create a session entity and several reading events. The person can see one entry
  and correct a particular reading.
- A **saved view** stores a query and presentation. A **collection** stores chosen
  membership. Both can appear as named pages. Keep their different editing semantics.
- An **operation** performs work. A **query** reads data. A **capability** describes
  something a caller can invoke. An action can open an editor before anything is written.
- A **fold** computes **derived values**. A calculation can change without rewriting
  a personal fact. A rule can have an effect outside Ryot and needs separate controls.

Keep Ryot, Ryo, RyotQL, the kernel, plugin identities, SDK package names and the
top-level repository layout. Use **plugin** for installation, authoring and administration.
Use **draft** for the editable source. Retire **workspace** from everyday navigation.

## Code changes at implementation time

Keep naming edits separate from behavior changes so a reviewer can verify each one.

| Current name | Agreed name | What to update together |
| --- | --- | --- |
| `AppSchema`, `AuthoredAppSchema` | `PropertySchema`, `AuthoredPropertySchema` | [Field definitions](../../../packages/contract/src/schema/property-schema.ts), related validators and inference helpers, [Plugin Kit exports](../../../packages/plugin-kit/src/schema.ts), SDK references, templates and authored examples |
| `AppContract`, `AppGroups` | `RyotHttpApi`, `RyotHttpApiGroups` | [HTTP declarations](../../../packages/contract/src/contract.ts), server assembly and typed clients. Preserve endpoints and payloads. |
| `PluginWorkspace`, `PluginWorkspaceService` | `PluginDraft`, `PluginDraftService` | [Draft contracts](../../../packages/contract/src/modules/plugins/workspaces.ts), service, repository, tooling, tests and developer docs. Keep draft revision and built revision distinct. |
| `plugins/workspaces/`, `plugin_workspace` | `plugins/drafts/`, `plugin_draft` | Module paths, generated template paths, table family, constraints, indexes and database migration |

Plan for existing private source that imports renamed SDK types. Test a rebuild and show
how to repair a failed import. Inspect persisted jobs, query names and the
[backup section](../../../kernel/backend/src/modules/backups/README.md#L204) separately.
A TypeScript rename alone gives no reason to change a serialized name. Verify an account
with an active plugin and a newer unactivated draft can still restore both.

Two changes require new behavior. Replace the navigation workspace with application
destinations. Split installation `isHidden` into the decision to run a plugin and independent
choices about where to show its features. A bulk replacement of either name would retain
the current coupling.
