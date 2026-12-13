# Extend the history people already have

[Working order](../implementation-plan.md) · [Two viewings](../target-architecture.md#the-two-viewings)

The first test is one film watched twice on the same day, once with Maya. The second
asks which books the person finished during weeks with three workouts. Both need the
same trustworthy history. Keep the source records in Media and Fitness.

## H1. Protect recorded facts and expose history

### Protect before changing any stored meaning

Start with the [destructive retirement case](../../../../kernel/backend/src/modules/changes/retirements.integration.test.ts).
An approved plugin update can currently remove all events of a retired type. Make the
test fail if **either** of two recorded visits disappears, including the unannotated one.

- Trace [schema changes](../../../../kernel/backend/src/modules/plugins/packages/schema-evolution.ts)
  through [data impact](../../../../kernel/backend/src/modules/plugins/packages/data-impact.integration.test.ts)
  and the final commit. Check type removal, stripped properties, invalidated choices,
  backfilled values and cascades. Treat unclassified history as durable. A new manifest
  cannot relabel already recorded facts as disposable.
- Reject destructive activation during review and recheck inside the committing transaction.
  Keep the active revision intact. A separately authorized migration or erasure must
  resolve the impact first. Start by refusing an unsafe update instead of building
  arbitrary data conversion.
- Keep enough trusted definition information for a readable, exportable record if the
  originating plugin is unavailable. Ensure a stale, incompatible or disabled plugin
  cannot run to render that fallback. Rebuild only designated calculations. Test an
  actual [Media recomputation](../../../../plugins/media/backend/fold/history.ts#L556).

### Read the same records across trackers

The activation protection above can land independently. Once D2 provides an entry list,
extend that history surface with typed projections from
[Media](../../../../plugins/media/shared/history-recipes.ts) and
[Fitness](../../../../plugins/fitness/shared/workout-history-recipes.ts).
Resolve occurrences, time precision, provenance, evidence and permitted correction actions
under the caller's authority. A measurement session can show several readings. A calculated
completion can point to its evidence without becoming an annotation target.

Use stable ordering and cursor-based paging. Test equal timestamps across page boundaries.
Show filters, entry detail and the owning correction action without AI. With a broken
screen, preserve unsent input, reopen the authorized basic form where available and keep
history and export reachable even when no safe write exists.

## H2. Keep one companion on one viewing

Deliver the following in separate, testable changes. Use one fixture across them.

### Support an existing durable target

Reuse the D1 fields. Store personal answers separately from plugin properties. Check
account, field, target type, durable identity and revision for every read and write.
Test a private recommendation on a shared movie and **Watched with** on just viewing A.
A different user of the same title cannot discover either answer. Changing a label keeps
the stable option ID. Hiding the input changes only the form.

Start with an already saved occurrence. For combined logging, pass personal answers to
the host separately from the domain payload. Resolve the declared target against the
actual entity or event key in the [change transaction](../../../../kernel/backend/src/modules/changes/README.md#preconditions).
Never guess from the latest row or array position. An invalid target rolls back both
parts. If the operation lacks a usable target, offer annotation after the successful save.

### Preserve identity through corrections and imports

1. Correct the viewing through [Media](../../../../plugins/media/backend/operations/media-activity-update.sandbox.ts).
   On [merge](../../../../kernel/backend/src/modules/entities/user-data/README.md#commit-and-replay),
   move the caller's references with the underlying records. Keep distinct occurrence IDs.
   Ask the owner to resolve conflicting item answers. Do not change another person's state.
2. For one source with a verified stable occurrence key, map account, portable source
   identity, kind and upstream key to the durable local record. Store enough evidence
   to recognize unchanged input after a correction. Do this atomically with the write.
   [Media's current run prefix](../../../../plugins/media/backend/imports/batch.ts#L323)
   cannot identify a viewing across runs. Prove a repeat in a fresh run, including a
   concurrent retry, leaves the correction intact. Conflicting source changes need review.
   If a source lacks a stable key, preserve distinct records and disclose uncertainty.
3. Before deletion, explain affected answers and whether a source can reimport the entry.
   Let the person retain a detached note or explicitly erase it. A returning record must
   never inherit a detached answer. Defer persistent import exclusions.
4. Extend [archive remapping](../../../../kernel/backend/src/modules/backups/archive/references.ts)
   for answers and source identities. Preserve unresolved answers for visible repair.
   A missing optional link cannot silently strand the note. Verify the source can still
   recognize its occurrence after restoring into a clean account.

### Replay the whole example

Publish the movie page before adding the field. Record A and B on 1 November. Select
Maya on A. Display 15 November as two calendar weeks after the latest shared viewing.
Move A to 4 November, merge duplicate titles, reimport, restore, rename the option,
hide the input and rebuild calculations. The date is 18 November. Only A has the answer.
Delete A and import again. The date disappears unless an earlier shared viewing qualifies.
Send no notification.

Compare each publication response immediately before and after the private-only edits,
holding the public facts fixed. Check names, counts, ordering, filters, history links
and a pre-existing agent grant. Confirm the owner can still filter by the answer.
Use the [correction](../../../../e2e/src/api/plugins/media/events/history-correction.test.ts),
[import](../../../../e2e/src/api/plugins/media/imports/imports.test.ts) and
[round-trip](../../../../e2e/src/api/kernel/backups/round-trip.test.ts) paths together.

## H3. Answer a question with evidence

Use read-only capabilities and the existing [Media](../../../../plugins/media/manifest/queries.ts)
and [Fitness](../../../../plugins/fitness/manifest/queries.ts) queries. Add only the
missing evidence or filters. Keep domain definitions in their owners. No new analytics
engine or model-dependent calculation is needed.

- Put one book completion in each of two weeks. Record three workouts in the first and
  two in the second. Include multiple sets per workout and force a page boundary.
  Interpret “three times” as exactly three distinct workouts by start. Use the account's
  [reporting calendar](../../../../packages/contract/src/modules/analytics/calendar.ts).
- Ask through Ryo and MCP under equivalent read-only authority. Return the first book,
  the week boundaries and links to the completion and three workouts. Verify that a
  personal 90% reading goal has no effect on a question about recorded completions.
  Open the supporting history after disconnecting AI.
- Test a date-only value, an instant that changes weeks across time zones, an unknown
  date, an inaccessible tracker and a truncated result. Disclose missing coverage
  without leaking excluded values. An incomplete answer cannot claim there were no
  matches. Confirm that neither question changes history.
- Repeat with “Which places would I revisit but have visited only once?” over the
  authorized diary. Verify access to the return preference separately from access to
  the item. Revoke it and repeat the query.
