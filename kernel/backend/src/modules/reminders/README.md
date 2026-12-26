# Entity reminders

Reminders are independent, owner-scoped occurrences. Scheduling stores a fixed UTC instant and a
named timezone. A reminder never changes collection membership. Imported or restored unfinished
records use `needs-scheduling`; they cannot run until the user creates a replacement occurrence.

## Transactions and lock order

Commands admit the account, and a create locks its idempotency key, before inspecting
current state. They then take the plugin ingestion lock in shared mode, entity user-data locks in sorted ID
order, and finally reminder rows. Due processing uses the same account, ingestion, entity, reminder
order, admitting the notification directly through `NotificationAdmissions` inside that transaction;
delivery starts only after commit. No transaction spans provider I/O.

Cancellation locks the reminder before revoking queued notification work through the notification run ledger.
Existing send claims cannot be recalled. Removed records retain a minimal tombstone for idempotency
replay and history hiding, separately from authored content.

## Scheduling and settlement

The frequent cron scans overdue work with 50-row keyset pages and a ten-page limit per state.
Failures defer only the affected row for 60 seconds. A due reminder admits its immutable
`notification.reminder-due` message directly via `NotificationAdmissions.admitWithin` with
`sourceKey: "reminder:<id>"` and records the admitted `notificationId` on the reminder in the same
transaction. The worker settles reminders from the notification delivery ledger once every channel
attempt settles (or immediately as `Not sent` when no enabled channels exist).

Clearing user data erases authored content and revokes queued work atomically. A claimed request may
still finish; it is never represented as recalled. Merge preserves independent IDs and immutable
admitted messages while remapping targets and parent scopes, including detached children retained by
reminders.

The backup owner restores unfinished history inactive with its original schedule evidence. V1
conversion belongs to server bootstrap and preserves date-only evidence without inventing a timezone.

## Reads and UI

`reminder` is an owner-only, kernel-audience RyotQL table. Shared recipes select safe authored data,
compact outcomes and replacement links. The account manager and the plugin host screen use the same
commands and editor. Server delivery/dispatcher configuration is a separate non-row HTTP read;
channel readiness uses an owner-scoped recipe. Terminal history removal hides content while keeping
its tombstone.
