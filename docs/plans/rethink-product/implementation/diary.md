# A restaurant diary in a few prompts

[Working order](../implementation-plan.md) · [Storage investigation](../tracker-definitions.md)

Build one new tracker all the way through. Use **Restaurant** for the item and **Visit**
for each occurrence. Put **Order** and **Would go back** on each visit. The person's
application chooses which pages and shortcuts appear. A second tracker can reuse the same
restaurants. No ordinary edit in this example should create or rebuild a plugin.

## D1. Prove ownership before adding screens

### Declare the shapes

Extend the application proposal from A3 with the affected types, fields, choices, tracker,
form and initial placements. Resolve the owner from the authenticated caller. Use stable
IDs and revisions. A label can change. Changing the target or value type requires a new
field. Retired definitions retain their meaning for existing data.

Reuse [property definitions](../../../../packages/contract/src/schema/property-schema.ts),
[definition checks](../../../../packages/contract/src/schema/app-schema-definition.ts)
and [value parsing](../../../../packages/contract/src/schema/property-values.ts). Support
text, number, date, yes/no, single choice, multiple choice and bounded numeric ratings.
Make the restaurant example possible with two field kinds first. Add the remaining
controls before enabling general field creation. Preserve false, zero and missing values
separately. Validate new input without discarding untouched historical answers.

### Store and isolate

Use private item and entry relations in the existing database. Keep type identity immutable.
Constrain the entry's account, type and allowed parent type together. Constrain its account,
item and actual parent type together too. Make a type with referenced facts impossible to
erase through ordinary editing. Use stable occurrence ordering that survives ID remapping.

Start with owner-only reads against seeded records. Prove that a person can see their entries
while a second account, an installed plugin, a previously issued agent credential and an
existing live publication learn nothing new. Test names, values, linked targets, counts,
search, filters and ordering. Use the [query visibility tests](../../../../kernel/backend/src/modules/ryotql/service.integration.test.ts)
and [publication tests](../../../../kernel/backend/src/modules/publications/service.integration.test.ts).
Keep these records out of existing broad entity and event sources.

**Decision point.** Two accounts can both define Restaurant differently. A visit can move
to another restaurant in its own account. Moving it to a coffee bean with the same label,
including by changing the claimed parent type, must fail on create, edit, merge and restore.
If that fails, settle the [storage boundary](../tracker-definitions.md#when-to-reopen-the-storage-choice)
before building more controls.

## D2. Log, query and restore a visit without AI

1. Add a kernel-owned participant to [change sets](../../../../kernel/backend/src/modules/changes/README.md#authority).
   Check target ownership, active definitions, expected revisions and typed values under
   the committing transaction. Preserve the distinction between retry and a second visit.
   Reject raw plugin changes claiming authority over a personal record. Exercise failure
   after validation and verify no orphaned record, receipt or partial edit remains.
2. Add authorized, pageable reads for the restaurant list, visit detail and history.
   Use bounded named recipes over the private sources. Apply scope before filtering,
   counting, sorting and pagination. Test a second page and two items with identical names.
   Keep history searchable after removal from ordinary navigation.
3. Add the previous-order lookup tested in the [investigation](../tracker-definitions.md#does-the-previous-order-need-custom-code).
   Ask for the latest visit to this item strictly before the new or edited occurrence.
   Break ties by effective creation time and stable order key. An earlier visit must never
   show a later meal. Backdating and editing the occurrence time recompute the hint.
4. Include definitions, retired options, records, source links, order and references in
   [streamed archives](../../../../kernel/backend/src/modules/backups/README.md#streaming).
   Restore through owning services with a complete typed map. Reject mismatched owners
   and invalid types atomically. Keep memory bounded. Cover [account retirement](../../../../kernel/backend/src/modules/accounts/lifecycle/retirement.integration.test.ts)
   and confirm deletion removes private data and its grants.

**Round trip.** Record Soup with **No** and Rice with **Yes** at the same time. Show Rice
on the next visit, Soup when editing Rice and no hint when editing Soup. Correct an order,
merge two restaurants, hide the hint, retire a choice, export and restore under new IDs.
Verify exact answers, identities, ordering, labels and history. Neither an unavailable
plugin nor a missing model can prevent opening these records.

## D3. Let a person and an agent edit the same tracker

Build the host list, detail, quick form and in-place edits using the same controls as W3.
Offer a small set of field and lookup choices. A hint is a read-only form element.
Removing it leaves the query's inputs and the history untouched. Hide the details of
typing and storage. Keep existing entries usable after a failed draft.

| Request | Confirmed change | Observable check |
| --- | --- | --- |
| “Track restaurants, what I ordered and whether I'd go back.” | Create or explicitly reuse types, create fields, tracker, form and initial placements in one checked transaction. | A conflict leaves no partial tracker. Retrying creates one diary. The person can log Soup immediately. |
| “Show my last order when I come back.” | Change one form to include the lookup. | Show Soup above a blank input. Disconnect AI and log Rice. |
| “Remove that hint.” | Remove the lookup from the selected form. | Both visits remain. The person can reverse the edit outside chat or do it by hand. |

Run the requests through Ryo and MCP with equivalent permissions. The agent can design a
form using structure alone. Reading existing answers requires a separate, explicit grant
to the relevant records and fields. Bind it to the caller, verify it on every use and test
revocation. A preview using real data stays local unless the person authorizes sharing it.
Show any additional access separately from the proposed layout. Creating a diary on
an empty account must work without sharing any existing records or screenshots.

Test undoing creation immediately after the first visit. Detach its presentation and
retire only definitions no longer needed by another tracker. Preserve labels, answers and
the history route. Reapply without duplicating definitions. In a separate test, add a
travel diary using the same restaurants, then remove the restaurant diary from Home.
The travel diary keeps working. Break a custom screen and demonstrate manual recovery.

**Stop and try a second example.** Use the same building blocks for coffee beans and
tastings. A second copy of the feature code or a new kernel branch for either domain
signals a missing reusable capability. A specialized timer can remain plugin code.
