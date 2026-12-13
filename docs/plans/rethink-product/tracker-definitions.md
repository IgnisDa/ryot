# Who should own a personal tracker?

**Recommendation for v11.** Let the account define Restaurant and Visit. Reuse Ryot's
property schemas, validation, change transactions and query machinery. Keep the new
records private to the account by default. Keep a plugin's involvement optional.

The distinction matters when someone changes their mind. A travel diary can reuse the
same restaurants. Removing the restaurant diary from Home leaves the travel diary working.
Changing the visit form leaves every previous order readable. Neither operation needs a
build, a plugin upgrade or an AI connection.

This investigation informs the [target architecture](target-architecture.md). It separates
two decisions. **Share the definition machinery. Give personal records their own access
boundary.** The first decision has stronger evidence than the precise table design.

## Three ways to build the diary

| Approach | What works today | What Ryot would still have to build | Decision |
| --- | --- | --- | --- |
| Two generic kernel schemas in the existing entity and event tables | Ordering, merges, event writes, queries and backup machinery already exist. | Enforce logical types on every path. Exclude private rows from existing reads, links, counts and publications. Resolve the person's fields separately. | Keep as an alternative if the access and type checks can be centralized. |
| A private plugin with declarations and no runtime code | A manifest can declare Restaurant and Visit. The server accepts typed visits. Plugins already have namespaced schemas, installation, revision and backup. | Editable forms and lookups, protection from destructive updates, sharing a type across trackers, recovery without an active build and private annotations on other domains. | Useful for distributing maintained capabilities. Avoid making each person's ordinary definitions depend on installation. |
| Account-owned declarations using the shared validators | The current field model covers the initial input types. Database constraints can keep a visit attached to the right kind of item. | A scoped definition reader, private records and queries, checked writes and backup participation. | **Preferred.** Introduce these only for facts the account defines. Keep existing domain records where they are. |

The alternatives overlap. All three can use the same property validators. A generic row
can carry a typed definition. A plugin can contribute a reusable form. The deciding cases
are **who can read a new fact** and **who can cause it to disappear**.

## What I tested

I used checkout `447834ed10`, Bun and disposable local PostgreSQL 18 databases with
Ryot's [baseline migrations](../../../kernel/backend/src/testing/baseline-migration.ts).
The examples below use synthetic accounts. The probes ran in memory or in temporary build
and database environments. The additional relations described below existed only in those
databases. These are observations and repeatable test cases for implementation.

### Can a private plugin record a visit without a script?

**Yes.** The [CLI build](../../../packages/cli/src/build.ts) produced an archive from a
TypeScript manifest and English messages with no runtime scripts or client. Separately,
I installed an equivalent script-free revision using the
[backend fixture](../../../kernel/backend/src/modules/plugins/packages/revision.test-support.ts#L275),
seeded one restaurant and ran the [event creation path](../../../kernel/backend/src/modules/events/routes.ts#L79)
through `ChangeSets`. Two visits with the same timestamp were saved. The first kept
`revisit: false`. A numeric order and an undeclared guest field each failed with
`invalid-properties`.

This rules out one objection to the plugin approach. The [starter's logging script](../../../packages/plugin-templates/templates/tracker/backend/operations/log-item.sandbox.ts)
is optional for this write. The experiment did not install that archive through the public
approval flow or produce a usable form. The [starter's screens](../../../packages/plugin-templates/templates/tracker/manifest/plugin.ts)
still supply interactions. All three designs need a structured way to change a form.

### How much of the definition system transfers?

Two private plugins could declare the same slug under distinct owners. Two kernel
declarations named `restaurant` in one [snapshot](../../../packages/definitions/src/snapshot.ts)
failed as duplicates. Separate snapshots could validate different shapes under the same
name. The current [owner contract](../../../packages/contract/src/modules/plugins/references.ts#L15)
accepts kernel and plugin owners. The [catalog](../../../kernel/backend/src/modules/definitions/catalog.ts)
combines kernel rows with effective plugin revisions.

I also ran [definition validation](../../../packages/contract/src/schema/app-schema-definition.ts)
and [value parsing](../../../packages/contract/src/schema/property-values.ts) directly.
Text, date, boolean, number, single choice, multiple choice and an integer rating from
one to five worked with plain user labels. Zero and false survived. An impossible month,
a label in place of a choice ID, a fractional rating and six out of five were rejected.
Renaming the label for the same option preserved the answer. Removing the field from
the strict schema made the old answer fail validation.

**Implication.** Resolve an account's fields to the existing property schema on the server.
Keep field and choice IDs stable. Retain retired meanings for reads. Validate a correction
against the editable fields and preserve untouched historical answers. A second validator,
a synthetic plugin and a new executable owner all add work the example does not require.

### Does the previous order need custom code?

I ran a bounded [RyotQL](../../../kernel/backend/src/modules/ryotql/README.md) lookup
over synthetic entities and events. The fixture included another account, a coffee bean
and two visits to the same restaurant at the same time. The initial query counted two
visits. Adding a lookup returned Rice. Removing it left the original result and rows intact.

There was a subtle error in the original proposal. Excluding just the visit being edited
showed Rice while editing the earlier Soup visit. The correct lookup uses the same
account, item and entry type, then selects the greatest
[history order](../../../kernel/backend/src/modules/events/README.md#L38) strictly before
the entry being edited. Ordering by occurrence time, effective creation time and order key
gave these results.

| Form | Hint |
| --- | --- |
| Log a new visit now | Rice |
| Edit the Rice visit | Soup |
| Edit the Soup visit | No hint |

The form stores a reference to this lookup. It never copies the result into the new order.
The query ran on the existing event source. A private source still needs an equivalent
recipe and access checks. The result does not establish that Ryo can edit a live form yet.

### Does a type ID protect a generic record?

I used two logical types under one physical schema in a fixture plugin to exercise the
existing [merge service](../../../kernel/backend/src/modules/entities/user-data/service.ts#L566).
Both items had the same name. With no merge identity declaration, merging a restaurant
into a coffee bean succeeded and moved both visits. Adding the required immutable
`typeId` to `mergeIdentityProperties` rejected that merge with
`identity-property-mismatch`. A direct event edit still moved a visit to the bean.

In a separate SQL prototype, the entry referenced both its declared parent type and its
actual parent through composite foreign keys. The same edit failed, including when the
edit also changed the claimed parent type. Cross-account reassignment and deleting a
referenced type failed. Moving both visits to another restaurant and marking their type
inactive preserved both orders. The constraints prove relationship integrity. Blocking
new writes to inactive types and changing a record's own type require write policy too.

### What reaches a plugin or a published page?

I ran the same broad event query through [user and declared publication execution](../../../kernel/backend/src/modules/ryotql/service.ts)
on seeded rows. Account A had three generic kernel events, two title events and one
private-plugin event. Account B had one event. The query selected IDs and properties.

| Read as | Observed result |
| --- | --- |
| A, user-subject plugin audience | All six of A's events, including the private plugin's event |
| B, user-subject plugin audience | Only B's event |
| A, declared publication query with an empty plugin list | All three generic kernel events |
| A, declared publication query including the title plugin | Those three events and both title events, including Maya embedded in one event's properties |

The [scope filter](../../../kernel/backend/src/modules/ryotql/executor.ts#L808) admits rows
with a null plugin owner. A [live publication](../../../kernel/backend/src/modules/publications/README.md)
runs its declared queries. Visitors cannot invent arbitrary queries. The risk is an existing
broad query picking up future data. This was a service-level probe with synthetic rows.
It says nothing about the contents of any live Ryot publication.

Moving Maya into a separate account-owned answer kept both the plugin query and the
publication from reading the name. Changing that answer left the publication unchanged.
The three generic rows were still visible. The separate private item and entry relations
used in the type experiment left both broad queries unchanged. They had no exposed
query source. New private read paths will need their own authorization tests.

### What survives an update, merge or restore?

I corrected one of two same-time visits and merged the duplicate restaurants using the
backend services. Both event IDs survived. With a separate answer keyed by account,
event and field, only the corrected event kept Maya. A mismatched account failed the
foreign key check.

I then exercised the [retirement change](../../../kernel/backend/src/modules/plugins/README.md#L696)
for a removed event type. The [current handler](../../../kernel/backend/src/modules/events/repository.ts#L975)
deleted both visits. With a restrictive foreign key on the answer, the same removal
failed and the transaction preserved both. This tested the authorized removal primitive,
outside the approval UI. A foreign key protects referenced records only. Unannotated
history needs the same product guarantee.

With a supplied restore map, [reference rewriting](../../../kernel/backend/src/modules/backups/archive/references.ts#L535)
remapped the event link. With no matching event it kept the text and dropped the optional
link. An unresolved personal answer needs a visible recovery path. The full Media import,
backup and restore sequence remains an [acceptance test](target-architecture.md#the-two-viewings).

## Smallest design I would take forward

Use a single database and the existing services. Add account-owned definitions and two
private record tables for new personal items and entries. Each fact has one authoritative
row. Media and Fitness keep their entities, events and operations. The person sees one
history through authorized reads over these sources.

| Concern | Proposed boundary |
| --- | --- |
| Definitions | Account, immutable type ID, kind, revision, allowed parent and active state. Fields have stable IDs, target, value schema and stable choices. Resolve the account from the caller. Keep personal declarations out of the global kernel catalog and plugin manifests. |
| New facts | Items carry account and type. Entries also carry parent and occurrence order. Constrain both `(account, entry type, parent type)` and `(account, item, parent type)`. Validate answers under field IDs and preserve their meaning across revisions. |
| Existing facts | Store additions to domain records separately with typed references. For a user event, verify the account and event together. For a shared title, verify access and keep each person's answer separate. Reject calculated or transient targets. |
| Writes | Add a bounded participant to [change sets](../../../kernel/backend/src/modules/changes/README.md). Recheck authority, revisions, types and targets during commit. Commit a domain operation and personal answers together or reject both. Retain the same retry identity through a lost response. |
| Reads | Expose private data through authorized history and named recipes. Apply access checks before filtering, counts, ordering and pagination. A model, plugin or publication receives only explicitly granted scope. Avoid exposing unrestricted private tables to existing query audiences. |
| Recovery | Carry definitions, retired meanings, stable ordering, source identities and typed target maps in account backups. Validate and reconcile before exposure. A tracker template omits all personal data. |

This introduces a real cost. Existing entity lists, search, history, merge, export and
restore do not automatically cover the private rows. Start with the restaurant list,
visit history, previous order, correction and recovery. Avoid recreating the plugin
runtime, general relationship engine or a visual schema editor for this case.

### When to reopen the storage choice

Prefer the existing entity and event tables if a smaller implementation can demonstrate
all three guarantees with shared checks. A per-screen filter would miss other callers.

1. An older plugin, agent credential or publication learns nothing new, including through
   joins, counts, links, search and changes to displayed names. The owner can still query
   the new records, and two accounts can use the same labels independently.
2. Changing the parent, merging, importing or restoring cannot cross an account or type.
   Every durable fact survives retirement, including those without any personal answers.
3. The diary and the two viewings survive an actual backup round trip. A person can
   correct a record and recover a missing reference without AI or a working plugin screen.

The [shared definition decision](#how-much-of-the-definition-system-transfers) survives
either storage choice. The cheapest way to discover a mistake is to exercise these cases
before building more form controls or supporting more tracker types.
