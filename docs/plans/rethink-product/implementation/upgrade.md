# Upgrade an existing account

[Working order](../implementation-plan.md) · [Migration requirements](../target-architecture.md#v10-migration-and-reconciliation)

**First change, U1.** Establish one repeatable comparison before touching application
storage. Keep this change in the server migration test area. Leave production mappings,
the public API and screens alone. Return for U2 after the weight shortcut works.

## U1. Account for the source records

The existing [SQL test](../../../../apps/server/src/migrations/history-handoff-sql.integration.test.ts)
checks staged rows, events and warnings. The [handoff test](../../../../apps/server/src/migrations/history-handoff.integration.test.ts)
checks admission and restart. Neither can tell a person whether every original record
has an outcome. Add that comparison without duplicating either suite.

1. Extend the [legacy test setup](../../../../apps/server/src/migrations/legacy-database.test-support.ts)
   and [history fixture](../../../../apps/server/src/migrations/history-handoff.test-support.ts).
   Capture expected source identities, values and explicit choices **before** migration.
   Use hand-checked expectations independent of the target mapping functions.
2. Run the existing mappings in an isolated database. Compare each source record with its
   actual destinations, handoff evidence or documented reason. Repeat from an interrupted
   state and after a completed rerun. Preserve a choice the person edited between runs.
3. Check both directions. Missing evidence, an unexpected destination and a swapped owner
   must fail even when total counts match. Multiple targets for one source are legitimate
   when the mapping calls for them. Two source occurrences on one day remain distinct.

| Case | Baseline expectation |
| --- | --- |
| `seen-present` and `review-present` | Two source records on one episode, each linked to its own event |
| `seen-complete` and `seen-progress` | Staged separately. Neither is counted as copied merely because migration finished. |
| `seen-dropped` | The title status survives. Its missing episode detail is explained against that same record. |
| `seen-disabled` | Waits for the owner to be enabled. No other owner sees the pending work. |
| A measurement with two statistics including a zero | One session and two readings, each on the correct metric with its unit, time and original value |
| A workout with repeated sets and a template | Preserve the distinct sets, values, units and template link. The template contributes no completed workout. |
| Explicit Media and Fitness interests | A disabled interest stays unselected even when it has history. Missing preferences remain distinguishable from an explicit empty selection. |

Start with the four history cases in one integration test. The legacy test helper currently
seeds Media and collection tables. Add the small Fitness and preference inputs only in the
follow-up tests that need them. Use [measurement mapping](../../../../apps/server/src/migrations/user-measurement-mapping.ts),
[workout mapping](../../../../apps/server/src/migrations/workout-mapping.ts) and
[view mapping](../../../../apps/server/src/migrations/saved-view-mapping.ts). Record any
pre-existing mismatch before changing behavior. Keep a failing case with its fix.

**Done when** the baseline identifies the specific owner, record and reason for each
difference. Have one example where counts agree but a value or link is wrong. Keep the
expected results useful for the later account report. No report UI is needed for U1.

## U2. Follow one episode to its final outcome

The [startup layer](../../../../apps/server/src/migrations/layers.ts) drops legacy tables
after migration. [Handoff](../../../../apps/server/src/migrations/history-handoff.ts)
groups staged records into uploads and removes staging after admission. A successful
admission says nothing about which episode was actually written. The
[instance report](../../../../kernel/backend/src/schema/tables/migration-reports.ts)
contains operator diagnostics across accounts. Keep those private to administration.

### Preserve the link

- Record an account-scoped outcome keyed by source kind and original identity while the
  source is still available. Capture the source key alongside the rows used to build each
  part. Keep a mapping to the admitted run and the particular item or operation within it.
  The [staging table](../../../../apps/server/src/migrations/history-handoff-sql.ts) has
  the legacy kind and ID. Today's handoff uses them for ordering and drops them from the
  part metadata. Carry that association alongside the upload through staging cleanup.
  Preserve the original upload bytes and hash across retries. On restart, recover the
  existing admission before trying another upload.
- Keep legacy translation in the server. Let the import service supply generic committed
  targets and issues. Check the [operation identities](../../../../kernel/backend/src/modules/imports/outcomes.ts)
  against [Media's batching](../../../../plugins/media/backend/imports/batch.ts). A part
  hash, filename or run ID alone cannot identify one viewing. If a successful operation
  lacks a stable correlation, carry one through the write before marking it transferred.
- Write the outcome with its mapping phase or committed result. Reconcile interrupted
  work from durable evidence. Preserve the necessary result before ordinary
  [import cleanup](../../../../kernel/backend/src/modules/imports/README.md#storage)
  can remove it. The user may delete an import report. That must never cause re-admission.

### Show the result

Give each person a paged, read-only upgrade report reachable outside plugin screens.
Show **Transferred**, **Pending**, **Needs attention** and **Omitted**. Each source record
contributes to one total. A partial transfer shows what survived and what needs attention.
Link to the actual destination or the remedy. Never forward raw admin details or another
person's identifiers. Avoid retaining the original private payload just for reporting.

Test a mixed run with a successful episode and a missing one. Interrupt after admission
and after a write. Try a disabled user, unavailable provider, cancellation with partial
commits, report removal and a restart. A pending row must resolve to a destination or an
actionable reason. Expand the same report to user-authored history, preferences and links
from the [mapping inventory](../../../../apps/server/src/migrations/README.md#mappings-and-omissions).
Account for documented omissions separately from reconstructible provider data.

## U3. Translate choices before retiring the old mapping

Land with [A2](application.md#a2-switch-the-shell). While legacy preferences and shipped
definition identities are available, translate them into the initial application selection,
order and targets. Keep named lists and their membership. Use history only to suggest
interests left unspecified. A completed phase must never overwrite a later customization.

Compare the old selection with the new arrangement for each fixture. Test fresh startup,
explicit emptiness, missing contributions and an interrupted upgrade. Preserve independently
disabled services. Remove the superseded navigation mapping when the new path reproduces
its intent. Leave the report reachable when the application is empty.

## U4. Rehearse the real upgrade and recovery

Follow the [migration runbook](../../../../apps/server/src/migrations/README.md#validation-runbook)
when a change affects legacy behavior and again for release. Use restored normal and larger
available dumps with disposable database and object storage. Record the original deployment
time zone. Build the shipped archives and server assembly first. Keep private data and
credentials out of repository fixtures and reports shared with developers.

1. Capture the source comparison and verify a restorable pre-upgrade copy. Run migration
   twice. Interrupt a separate copy between phases, edit a choice and resume.
2. Start normally to complete deferred imports and calculations. Check the account report,
   open individual entries and compare dates, sets, units, totals, active integrations
   and explicit choices. Check for unintended historical notifications.
3. Correct an entry, repeat an import and log through both the full form and shortcut.
   Export and restore into a clean account. Verify mapped references, private answers,
   revisions and continued logging. Rehearse the [operator recovery procedure](../../../../apps/docs/src/content/docs/self-hosting/upgrading/index.mdx)
   on the failed copy separately.

Record build, source coverage, differences, disposition and recovery result. Keep synthetic
evidence distinct from dump evidence. A missing dump leaves that part unverified. An
unexplained loss, duplication or privacy failure blocks release.

See the [U4 rehearsal results](upgrade-rehearsal.md) for verified coverage and open release checks.
