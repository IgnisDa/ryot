# Upgrade and recovery rehearsal

13 December 2026 · U4 · PostgreSQL 18

**Release decision stays open.** The database rehearsal can verify what Ryot recorded and
what it deferred. Completing provider imports and verifying original files still require an
operator rehearsal with a matched object store and working provider configuration.

## Scope

The baseline was `79db2b559b`. The integration fix and regression test end at `5113c27587`.
The server ran from source with the assembled Media and Fitness archives. Each custom-format
backup was restored into a separate database. Migration ran against disposable copies with
isolated storage and outbound provider access blocked. No customer data, connection settings
or screenshots from these copies belong in fixtures.

| Copy in rehearsal order | Deployment time zone | Evidence                                                                     |
| ----------------------- | -------------------- | ---------------------------------------------------------------------------- |
| 1                       | Asia/Kolkata         | Clean, interrupted, recovery and isolated normal startup                     |
| 2                       | UTC                  | Multi-account upgrade, including a disabled integration with a malformed URL |
| 3                       | UTC                  | Custom item copies, deferred history and an unlinked review                  |
| 4                       | Europe/Stockholm     | Large catalog. Deployment zone is provisional                                |

## Database results

All four copies passed the source identity and restart comparisons. The first and third
ran on the baseline. The second and fourth ran with the integration fix. A separate copy
of the first also exercised the fix with deliberately damaged addresses.

Across the four copies, 2,108,708 expected report entries matched, including expected private
copies. Of those, 2,081,899 transferred, 26,801 were pending, one needed attention and seven
were omitted. All pending rows matched staged history with no event yet and a parent awaiting
population. One review lacked a consumption link. The omissions were five retired integrations,
one invalid integration URL and one malformed episode record. No transferred event or item
reference failed the ownership check.

All 59,475 sets and 534 measurement readings matched after the conversions below. The workout
session comparison also matched. Negative durations and energy were treated as unknown under
the migration policy. Historical set completion times outside the session produced warnings.
One integration's unset disabled flag took the enabled default. Every explicit flag matched.
Both plugins had matching active configuration revisions and ready installations on every copy.
Migration-only startup produced no historical triggers, script runs, notifications or deliveries.

The normal-startup copy reached the backend with notifications disabled. Its one staged entry
remained recoverable with an import setup warning. There were no notification or delivery rows
during observation. Provider imports and completion of background calculations remain unverified.
The empty object stores produced unresolved asset warnings. No substitute files were supplied.

## How to interpret the checks

- Compare the multiset of owner, source kind and source ID against the personal reports.
  Include the owner's preferences, authored items, library links, collections and memberships,
  history, workouts, templates, measurements and integrations. Count the expected private
  copies of another person's custom items separately from originals. A transferred reference
  must resolve to the same owner's event or an accessible item.
- Compare session starts and ends at millisecond precision, valid recorded active durations,
  and each ordered set's reps, rest, weight in kilograms, distance in kilometers and duration
  in seconds. Compare readings by owner, metric, instant and value. Match retained integrations
  by owner, ID, type, provider and disabled state.
- Compare counts and order-independent row fingerprints before and after a second
  migration-only startup. Include preferences, application revisions, plugin installations,
  configuration and catalogs, entities, relationships, events, handoff rows, reports,
  integrations, reminders, notifications and automation activity.
- Separate pending handoffs from saved events. Check the parent needs population and the
  report has the corresponding pending entry. A pending row alone cannot prove successful
  provider resolution.

## Recovery and exceptions

An interruption after the application selection committed left the original tables available.
Changing the stored time zone to Europe/Paris, selecting French for both languages and
explicitly clearing the page selection survived a restart under America/Chicago. The resulting
source identities and workout sets matched the clean upgrade.

An invalid deployment time zone stopped a separate copy before users were transferred.
The failed database was set aside, the original backup restored into a new database and the
upgrade repeated under Asia/Kolkata. The report identities and workout sets matched the
clean upgrade. This exercises database recovery only.

A disabled integration originally stopped the multi-account migration. The fix skips an
integration when its only settings validation failure is the base URL. The owner sees it
under **Omitted** and can recreate it. The administrator warning identifies the integration
without recording the rejected URL or credentials. On a separate modified copy, a missing
URL and a malformed URL produced two omissions. The three valid integrations transferred
and a second startup left the audited rows unchanged.

## Separate synthetic checks

The focused API and browser suites covered the upgrade report route, full measurement
entry and shortcut retries, corrected viewing reimport, private answers on same-day viewings,
tracker isolation and backup reference remapping. These checks used test accounts.
The screenshots use a synthetic report.

## Remaining operator checks

1. Confirm the fourth deployment's zone. Repeat that copy if it differs.
2. Repeat with matching object storage and provider access in a controlled environment.
   Resolve missing files, let deferred imports and calculations finish and restart once more.
   Verify no unintended historical notifications or duplicate admissions.
3. With authorized test accounts on the upgraded instance, open report links and check the
   source dates, preferences and totals. Correct and reimport a record, log through both
   entry points, restore a fresh export into a clean account and continue logging.
   Verify private answers and revision ownership after restore.
