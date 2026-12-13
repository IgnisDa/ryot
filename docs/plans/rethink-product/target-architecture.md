# Target architecture for a personal Ryot

**Proposal for v11.** Keep one installation of each required plugin per account. Give the
account one application initially. Let it arrange trackers, individual pages and actions
independently of the plugins that supply them. Keep every recorded fact addressable after
the person resets that application.

The [specification](specification.md) describes the experience. The [assessment](architecture-assessment.md)
explains the constraints in the current code. This design uses the [agreed terminology](terminology.md).
The [tracker investigation](tracker-definitions.md) compares three ownership models and
records the database experiments behind this proposal. The storage choices and interfaces
remain open to evidence from implementation.

## What v11 needs to prove

Keep one application, a small set of editable forms and actions, private personal history
and a path back from a failed change. Verify v10 migration and reconciliation throughout.
Use a second arrangement in tests to detect accidental coupling to the first.

Defer the switcher, template distribution, automatic merging of edits, selective undo,
combined code and layout activation, general rule authoring and full offline operation.
Existing domain automations continue to work. New personal calculations can show a date
without delivering a notification.

## Start with one input on a phone

Someone puts **Log weight** on Home in their Personal application. They can still record
several measurements together in Fitness. Later, they want that full form in a second
application called Gym.

| Decision | Owner | Example |
| --- | --- | --- |
| Which measurements exist and how a valid reading is saved | Fitness | Weight is a particular metric with a unit and validation rules. |
| Which pages and actions go together by default | Measurements tracker | A history page and a logging action |
| What this shortcut opens | Personal application | The logging action with a preset selecting just the weight metric |
| What the other application opens | Gym application | The same action with the full form |
| Which reading was recorded, when and by whom | Account history, interpreted by Fitness | One entry visible through either form |

The person can remove the shortcut, reset Personal or change Gym's defaults without
editing a single reading. This is the first test of the architecture. Create the second
application in a test fixture. Ship one application without a switcher.

## What the system stores

### Application choices

An `Application` has an account owner, stable `ApplicationId` and current revision.
The account identifies its default application. Resolve it on sign-in and allow it to be
empty. Never require a visible installation to reach Home, history or settings.

Store a small document of the person's choices for each revision. Use stable references
and typed values. Exclude credentials, compiled artifacts, query results and recorded entries.

| Choice | Stored information |
| --- | --- |
| Trackers | Selected definitions and whether the person follows the suggested selection or chose their own, including an explicit empty selection |
| Navigation | Ordered destinations with independent IDs, page targets and optional labels |
| Home | Ordered references to summaries and shortcuts, each with its own ID |
| Actions and forms | The source action and preset for each shortcut, including supported field choices and defaults |
| Search | Included sources and explicit exclusions for ordinary search |

Start with complete snapshots. While a person uses the defaults, resolve the current
suggestions. Once they arrange a section, store its ordered selection, including an empty
selection. A later rename cannot bring back **Upcoming** after they remove it. Offer new
suggestions separately. A missing target retains its place and settings until repaired or
removed. Reset returns one application to its defaults.

The same action can appear in two places. Editing one shortcut changes its preset alone.
Changing the tracker's default form is a different edit. Show which places inherit the
change before applying it. Account units, connections, enabled rules and permissions stay
outside the application document.

### Definitions and running code

Use three sources for `TrackerDefinition` and its referenced actions and pages.

- Shipped plugins declare contributions through their manifests. Media can contribute
  Movies and Books separately. Fitness exposes the measurement editor as an action.
- The kernel supplies generic forms, lists, history and summaries. An account can own
  tracker definitions composed from these and from authorized plugin contributions.
- A private plugin can supply an interaction, importer or calculation that needs code.
  Existing server builds, sandbox execution and activation reviews continue to apply.

Resolve a contribution by its owner, kind and stable key. Within an instance keep exact
owner references. At execution, check the current installation, revision, configuration,
permission and input under the existing [plugin dispatch rules](../../../kernel/backend/src/modules/plugins/README.md).
Keep a submitted operation pinned according to its original execution contract. A new
installation with a matching display name cannot take over a broken reference.

Use [definition validation](../../../packages/definitions/README.md) for shared structural
checks. Resolve account-owned declarations separately from kernel and plugin definitions.
Compose the authorized results for the caller at known revisions. Return the effective
pages, actions, search sources and individual availability problems to the client. Refresh
after committed changes and on resume. Two applications can share the account's definitions.

### The shell

The shell owns Home, the navigation order, search, recents, the return path after logging
and recovery. It reads the same resolved application on mobile and desktop. Use existing
[page targets](../../../packages/contract/src/modules/pages/schemas.ts) for views, items
and plugin routes. Opening a link outside ordinary search scope checks access and returns
to the caller's context. It never changes the person's selection.

Home renders a small set of host-owned summaries from bounded, declared queries. Let each
summary load and fail independently. Open a specialized editor through the existing page
runtime. Keep arbitrary plugin JavaScript out of the shell. A failed summary can offer
**Try again** while the rest of Home remains usable.

Removing a tracker changes the destinations, shortcuts and search sources it contributed.
Keep independently added references even if they point to the same target. Pausing an
integration or disabling plugin execution requires a separate decision. Neither presentation
choices nor an application's ID grant, revoke or expand access.

## How changes work

### Editing an application

The client, Ryo and MCP use the same server operations to inspect the effective application,
propose changes, preview them, apply them and undo an edit. Expose them through the existing
[agent catalog](../../../kernel/backend/src/modules/agent-tools/README.md). The model
never needs to edit a plugin just to rearrange Home.

1. Read the application revision and the definitions used by the edit. Refer to existing
   destinations, actions and fields by stable IDs. Resolve a name only when it is unambiguous.
2. Produce one canonical proposal containing the exact changes to definitions, forms and
   application choices, their base revisions, affected references and permission or data
   consequences. Bind approval to that content, account and caller. Render both the preview
   and confirmation from it. A manual Save can confirm the visible edit directly. An
   agent cannot substitute a different edit under an existing approval.
3. Keep preview input temporary. Block writes to real history, automation dispatch and
   external calls. Use supplied examples or locally rendered, authorized data. Let the
   person inspect what would leave Ryot before sharing a capture or personal values with
   a model. The existing plugin trial tool is insufficient for this guarantee.
4. On apply, verify authority, the approved contents and the [retry receipt](../../../kernel/backend/src/modules/mutations/README.md#idempotency-keys).
   Return the original result for an authorized identical retry. For a new request, recheck
   revisions and availability under the write lock. A stale edit shows what changed and
   lets the person reapply it. Commit all affected definitions, choices, summary and receipt
   in one transaction. Notify other devices after commit.
5. Undo the latest edit by saving the previous choices as a new revision. Check the current
   revision first. If another device has changed it, show the conflict. Preserve new facts,
   historical field meanings and any definitions now in use. Keep changes and reset
   accessible outside chat. Test a preview of one edit followed by an attempt to apply
   a different edit with the same approval. Nothing should change.

When a customization needs code, build, review and activate that draft separately. Then
propose the application edit against the active contribution. A stale application edit
leaves the code active and the arrangement unchanged. Show both outcomes and offer to
retry the arrangement. Undoing a shortcut has no effect on installed code.

### Logging weight

The `ActionDefinition` declares an editor, a schema for configurable inputs and a supported
submission operation. Fitness declares a selectable metric. The `ActionPreset` stores a
typed reference to the chosen metric. The value someone types belongs to the submission.

1. Open a lightweight form rendered by Ryot using Fitness's declared inputs. Resolve the
   metric and unit at use time. Focus the value input on a phone. If the metric is missing,
   offer setup or the full form. Keep specialized interactions in their plugin editor.
2. Submit through the [Fitness operation](../../../plugins/fitness/backend/operations/measurement-reading-log.sandbox.ts)
   using the [background submission path](../../../kernel/client/src/modules/background-submissions/service.ts).
   Preserve entered input through a refresh or interruption when safe. Distinguish an
   unconfirmed submission from a saved reading. Reuse the same identity after a lost
   response. A deliberate second reading receives a new identity even if time and value match.
3. After a confirmed save, return to the same position on Home. Both applications read the
   same underlying session and readings. A correction goes through Fitness. Removing the
   shortcut changes only application choices, including when a submission is in flight.

The kernel handles typed references and dispatch. Only Fitness knows how measurements work.
Apply the same boundary to a workout timer or a Media progress editor.

## A tracker with no custom code

**The account defines Restaurant and Visit.** Its tracker references those types from
forms, pages and actions. A travel diary can reuse the same restaurants. Removing either
tracker from the application leaves both the types and the recorded facts available.

Resolve each type by account and immutable ID. Compile the allowed fields into Ryot's
[existing property schema](../../../packages/contract/src/schema/property-schema.ts).
Keep instance-wide kernel declarations and installed plugin revisions separate from these
private definitions. No source generation, installation or build is needed.

Start with [private item and entry tables](tracker-definitions.md#smallest-design-i-would-take-forward)
in the same database. Give an entry a declared parent type and enforce it against the
actual item within the same account. Validate creation, correction, reassignment, merge,
import and restore. Existing generic rows are visible to broad plugin queries and the
merge check alone cannot prevent a visit being moved to a coffee bean. Private tables
require explicit query, search, history and archive support. Media and Fitness records
stay in their current stores.

| Request | Persistent change | Result |
| --- | --- | --- |
| “Track restaurants, what I ordered and whether I'd go back.” | Define Restaurant and Visit, two visit fields, a list, a detail page and a log action. Add the chosen destination to this application. | Each visit belongs to one restaurant. Repeat visits remain distinct. |
| “Show the last order when I come back.” | Add a read-only lookup to the visit form. Use the latest visit for this restaurant before the new or edited visit in [history order](tracker-definitions.md#does-the-previous-order-need-custom-code). | Display the previous order as context. Leave the new order blank. The first visit has no hint. |
| “Remove the hint.” | Remove the lookup from the form. | All visits, including ones logged after adding the hint, remain readable. |

Keep the supported building blocks small. Use references to fields, validated selections,
typed operations and named [RyotQL](../../../kernel/backend/src/modules/ryotql/README.md)
recipes. Allow a bounded lookup such as “last matching entry”. Keep free-form scripts out
of form definitions. A timer with custom controls can open a plugin editor while the rest
of the tracker remains editable by hand.

Create types, fields, the tracker and initial application choices in one approved write.
Let people edit ordinary fields, choices and hints by hand. Undoing creation detaches the
presentation. Retire definitions created solely for this tracker only when no other
configuration needs them. Retirement prevents new entries and keeps old ones readable.
Reapplying the change reuses those identities. Erasing facts requires a separate decision.

## Facts that survive a change of application

### Personal fields

A `PersonalField` has an account, a stable ID, a target type, a label and a value type.
Start with text, number, date, yes/no, single choice, multiple choice and a rating backed
by a bounded number. Choice IDs survive label edits. Keep one current value per account,
field and target. Missing, false and zero have different meanings. Use typed item and
occurrence references with explicit constraints and revision checks. Store annotations
on domain records separately from their properties, including on shared provider titles.

Preserve field identity across a rename. Hiding a field changes one form. Retiring a field
or choice keeps its definition and values readable through later corrections. Start a new
field for a different type or target. Defer conversion tools.

Use the [change set transaction](../../../kernel/backend/src/modules/changes/README.md)
for personal values submitted with a record. Resolve a new target from the committed
command's typed item or event key inside that same transaction. The kernel checks ownership,
the field definition and target eligibility. Reject the whole submission if either part is
invalid. A private plugin cannot amend Media's event by claiming to own a personal field.
The host owns personal inputs even in a workflow that opens a plugin editor. A plugin
operation receives only its declared arguments. If the operation cannot identify a durable
target for the same commit, offer to annotate the saved record separately.

### Private reads

Require explicit access to personal records, field names, options and values before a
query can filter, sort, count or display them. Include search, linked records and derived
results. A plugin, publication, Ryo session or MCP credential gains no new authority when
the person adds a field. Check grants again on every read. Keep private values out of
model context unless the person has authorized that use.

Publish a movie page before adding **Watched with**. Repeat the same request after
recording Maya. The public result, including counts, must stay unchanged. Check an
existing plugin and agent credential too. Verify that the owner can still filter by Maya.
See the [publication experiment](tracker-definitions.md#what-reaches-a-plugin-or-a-published-page).

### History and source identity

`HistoryEntry` is a read model. It carries an item, occurrence time and precision, source,
supporting record references, personal fields and the permitted correction action. Resolve
it from recorded facts. Use a domain-declared stable anchor, such as an explicit viewing
event or a measurement session. Let a single entry show several readings, each individually
addressable. Only durable records may carry annotations or source identities. A
[recomputed completion](../../../plugins/media/backend/fold/history.ts#L556) can disappear
and be recreated. Offer its underlying recorded occurrence when one exists.

Three identities serve different purposes.

| Identity | What it answers | Lifetime |
| --- | --- | --- |
| Submission key | Have we already committed this request? | The supported retry window |
| Source occurrence key | Has this source supplied this particular occurrence before? | Across imports, merges and restores when the source provides a stable key |
| Local record reference | Which exact item or occurrence does the person mean? | Through edits and merges, with typed remapping on restore |

For stable imports, map the account, portable source identity, record kind and upstream
occurrence key to the local anchor. Record enough source evidence to distinguish a repeat
from a changed upstream value. An unchanged repeat preserves local corrections. Conflicts
go to review. When a source lacks a stable key, report uncertainty and preserve distinct
records. Never manufacture an identity from a date and title.

### The two viewings

Use this sequence to test the complete write and recovery paths. Both viewings have stable
source keys. Show a date two weeks after the latest shared viewing.

| Step | Required result |
| --- | --- |
| Watch the same film twice on 1 November. Add Maya to viewing A. | A and B have different anchors. Only A qualifies as shared. The calculated date is 15 November. |
| Correct A to 4 November and merge duplicate titles. | A moves to the surviving title with its annotation. B stays on 1 November. The due date moves to 18 November. |
| Reimport in a new run, then restore a backup. | Two viewings remain. Restore maps A's source identity and field value to the same restored anchor. The date is still 18 November. |
| Rename Maya's option and remove **Watched with** from the form. | The renamed option remains visible on A in history. The calculated date stays on the 18th. |
| Delete A in a separate run. | Preview the affected answer and explain whether the source can bring A back. With no earlier match the date disappears. B never inherits Maya. |
| Import after deletion. | A returning occurrence has no inherited annotation. Tell the person what returned. |

On merge, update typed references in the same transaction as the affected facts. Two
conflicting item annotations need an explicit resolution. A missing restore target leaves
an identifiable, recoverable note that the person can reattach or erase. Defer persistent
import exclusions. They require a recognizable source key and a choice about retaining it.

### Calculate the date first

Select the latest matching entry in a specified scope and add local calendar days. Keep
the calculation independent of the form. Recalculate on correction, deletion, field changes
and time zone changes. If deletion exposes an earlier match, use it.

Defer delivery for new personal rules. The [signal scheduler](../../../kernel/backend/src/modules/signal-schedules/README.md)
restricts query inputs and expires delivery evidence. A backup taken before a send cannot
prove what happened afterwards. A crash after acceptance by a delivery service poses the
same problem. Require reconciliation or a provider-supported retry identity before
resending anything uncertain.

## A question across trackers

For “Which books did I finish in weeks when I trained three times?”, use the same
account-scoped reads that power history. Media identifies dated book completions. Fitness
identifies workouts by recorded start. Group both using the [reporting calendar](../../../packages/contract/src/modules/analytics/calendar.ts)
and count distinct workouts. Preserve date-only values and disclose unknown dates, unavailable
sources, incomplete pages or pending calculations. A personal reading goal on Home changes
the answer only when the question asks for that interpretation.

The result includes week boundaries and links to each matching completion and workout.
Use a read-only execution context and page through all relevant records. With a book in
each of two weeks and three workouts followed by two, the result contains the first book
and its three supporting workouts. Open the same evidence with AI disconnected.

## v10 migration and reconciliation

Treat reconciliation as a release condition. Establish a representative v10 fixture and
its expected report before changing persistence. Run it again when definitions, history,
the application or the archive change.

1. Capture explicit choices, source identities, library and viewing counts, workouts,
   sets and measurement units per account. Translate explicit choices before suggesting
   interests from activity. Preserve the intent of [legacy mappings](../../../apps/server/src/migrations/saved-view-mapping.ts).
2. Give every source record one attributable outcome. Link preserved records to their
   destinations. Explain unresolved or omitted records and what the person can do next.
   Follow [deferred episode imports](../../../apps/server/src/migrations/README.md#history-handoff)
   through completion or a reported reason. Reconcile totals without leaking another
   account's records.
3. Open individual records, correct one, import again, continue logging and restore a
   backup. Check identities, values and units as well as counts. Rehearse operator rollback
   on a failed migration. An unexplained loss or duplication blocks release.

## Upgrades, recovery and data access

- **Plugin updates.** Classify durable records and disposable calculations explicitly.
  Block [destructive retirements](tracker-definitions.md#what-survives-an-update-merge-or-restore)
  that affect retained facts. Treat unclassified history as durable. Require separately
  approved migration or deletion before applying an incompatible update. Retain enough
  field and type information to read and export facts without running old code.
- **Upgrade or screen failure.** Validate changed defaults, action presets and dependent
  contributions against the new catalog. Isolate invalid targets. Offer a host-rendered
  form bound to the same authorized operation. Keep unsent input when safe. If writes
  cannot be validated, keep history and export accessible outside the failed screen.
- **Account recovery.** Include definitions, choices, private items and entries, personal
  answers, stable order and source links in the [account backup](../../../kernel/backend/src/modules/backups/README.md).
  Map typed references before exposing data. Preserve field meanings even if a plugin
  cannot run. Rebuild derived values. Losing AI or authoring access must leave personal
  records readable and exportable.
- **Sharing.** Keep private definitions private. A future tracker template exports only
  reviewed structure and behavior. A recipient supplies connections and approves external
  effects. Keep this separate from publishing a read-only page or restoring an account.

## Where the code belongs

| Area | Responsibility |
| --- | --- |
| `packages/contract`, `packages/definitions` | Portable references, declarations and shared validation |
| `kernel/backend/src/modules/applications` | Choices, revisions, default resolution, conflict handling and undo |
| `kernel/backend/src/modules/trackers` | Tracker definitions, account types, private records and bindings to existing capabilities |
| `kernel/backend/src/modules/personal-fields` | Field identity, values, access checks and lifecycle participation |
| `kernel/backend/src/modules/history` | Entry assembly, provenance, evidence links and recovery reads |
| Existing change, query, backup, plugin and notification modules | Enforce their current guarantees for the new records and references |
| `kernel/client` and shared UI | Home, navigation, search, quick actions, generic forms, previews and recovery |
| `plugins/media`, `plugins/fitness` | Domain declarations, operations, imports, corrections and specialized editors |
| `apps/server` | Legacy migration, reconciliation and assembly of shipped functionality |

These are ownership boundaries. Add modules as the first behavior needs them. The kernel
must be able to run the same paths with an unrelated tracker and no Media or Fitness IDs.

## What would change this design

1. **Two applications and one reading.** Change both layouts on separate devices. Retry
   the log, undo the shortcut and restore the account. If the reading duplicates, the
   second layout changes or a background import stops, fix application ownership first.
2. **Two viewings and one companion.** Repeat the import before and after deletion. Test
   a second account and an existing live publication. If ownership or identity is
   ambiguous, narrow the supported targets before exposing personal fields.
3. **Two visits and one change of mind.** Create and revise the diary through Ryo and
   MCP with equivalent access. Log again without AI, break a custom screen and recover
   without a developer. If removing the last-order hint requires editing source, the
   structured tracker model is incomplete.
