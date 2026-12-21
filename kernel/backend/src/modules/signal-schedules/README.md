# Signal schedules

Plugins declare signal schedules to emit an actor-audience signal of their own when a dated row
becomes due. Each schedule is a RyotQL row query over an entity subject; there is no materialized
schedule table. Calendar sources are display-only and do not notify.

## Declaration

A schedule names its `signal`, a date `dueAt` field with `date` or `instant` precision, a text
`occurrence` field, signal `properties` mapped to projected fields, an optional positive
`delayDays`, optional `freshness` (a date `confirmedAt` field and `maxAgeHours`), and an optional
`entitlement`. A date-precision schedule may also bind an `instantAt` field for rows with a known
time. Manifest validation checks projected fields, the subject alias, that the
signal is an actor-audience signal of the same plugin, and that the query reads only `entity`,
`relationship` and `event` tables and never the clock. Installation validates the query with
plugin-audience access and the field kinds; `self` references bind to the installed plugin. The query
owns eligibility through its `where` clause.

## Delivery

The frequent cron evaluates effective schedules for users with an active subscription to the declared
signal, leaving out schedules whose `entitlement` the deployment does not hold. Each user's
reporting timezone defines their day. A row is due when `dueAt` plus `delayDays`
falls in the local day or the two catch-up days before it. Rows with an instant use that value and
are bounded by now. Rows older
than the window are skipped, not sent late. A null `confirmedAt` has no freshness requirement; an
older value defers the row until the owner refreshes the data.

The worker queries as the recipient, so the query's own visibility rules decide the audience. Each
new occurrence commits the signal through the kernel signal writer (see
[automations](../automations/README.md)) with a deterministic execution ID. Its ledger's check admits
the account and takes the occurrence's delivery lock, writing nothing when the occurrence is already
recorded; its record step stores `(user, plugin, schedule, occurrence)` in `signal_schedule_delivery`
with the signal's trigger in the same transaction. Dispatch starts after commit. A recorded
occurrence is never planned again, even if its date later moves, until retention deletes the row
after 30 days. A failing target, or one whose signal is blocked, is logged and saves no evaluation, so a later run tries it again.

## Evaluation

A run evaluates only targets that may hold a new due occurrence. The window's start and the freshness
boundary only move forward, which removes rows, so a new occurrence appears only when the window's end
passes a known `dueAt` or when data the query reads changes.

`signal_schedule_evaluation` keeps, per target, the PostgreSQL snapshot of the run that evaluated or
last advanced it, the time zone and content language it used, and `next_due_at`. That is when the
earliest fresh row due in the three days after the window's end enters the window (`dueFrom` in the
contract's calendar module), when the window reaches the end of those three days if there is none, or
the evaluation time when the occurrence page limit cut it short. The closed look-ahead lets the
queries start from an index on `dueAt`. A schedule with `instantAt` also looks three days past the
instant window, and the earlier entry time is kept. An evaluation is saved only when every occurrence
it found was delivered or already recorded.

Statement triggers (`platform/db/data-changes.ts`) record each transaction that writes entities,
relationships, events, derived values, translations, enrichment requests, plugins or installations
in `data_change` as `(user, schema slug, transaction ID)`. A global change (null user) to an entity or
relationship, or to an entity's translation or provider check, carries the row's schema slug; a user's
change and a global plugin change carry none, and the latter reaches every target. Rows are only
inserted, so writers never wait for each other.

A schedule's `read_schema_slugs`, computed at ingestion by `signalScheduleReadSchemaSlugs`, bounds the
global rows its queries can read. Each table with a catalog `globalSchemaField` (entity, relationship)
must be bounded by schema slug in its query set's `where`, inner join or own left join condition,
through `eq` and `in` with text literals, `and` and `or`; the declared subject schemas bound the
subject. An unbounded table, or a `readsEverySchema` field such as `relatedPopulationStatus`, leaves
the schedule unbounded (null). Event rows are never global.

A data change is one the evaluation's snapshot does not see: a change by a transaction at or after the
snapshot's `xmax`, or by one still running when it was taken, which is found once it commits whatever
its ID order. Each of the user's key, the global key without a schema, and the global key of each schema
the schedule reads is checked with two index probes, its latest change and its changes by those running
transactions, so a check never reads the changes the snapshot already saw. An unbounded schedule checks
every global row at or above the snapshot's `xmin`.

One query per page of 50 targets, ten pages per run, lists the targets to evaluate: those without a
current evaluation (none, another time zone or content language, or an unseen data change) and those
whose `next_due_at` has passed. Targets are listed in `(user, plugin, schedule)` order, and a run that
reads all ten pages leaves the next to resume after its last target, so failing targets cannot hold
back later ones. Nothing else moves a target's result: its queries cannot read the clock, date
boundaries arrive at `next_due_at`, freshness only expires, and revision or catalog changes write a
plugin or installation row.

Each run first deletes deliveries older than 30 days, evaluations older than two days, and the
`data_change` rows below every remaining snapshot's `xmin`, whatever the dispatcher configuration;
with `scheduler.disableDispatchers` it evaluates nothing after that. Otherwise it takes its snapshot
and advances to it every current evaluation over an hour old with no unseen data change and no
`next_due_at` by now. One subquery defines the current targets: each schedule in the active revision
of a listed, effective installation, for an active user subscribed to its signal, whose entitlement
the deployment holds; other evaluations age out. Runs are serial because the frequent cron runs one at
a time. A page's evaluations are saved together; occurrences come in pages of 100, five per target.
