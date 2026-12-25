# Fitness Plugin

`shared/plugin-identity.ts` declares `ryot/fitness`. Generic authoring rules belong to the
[plugin authoring reference](../../apps/docs/src/content/docs/plugins/reference/index.mdx). Domain recipes and operation schemas live in
`shared/` so client and sandbox code use the same contracts through neutral imports.

Workout details page the current exercises, sets, and recorded taxonomy independently of
comparisons. A grouped query returns the previous workout date and complete measurement totals
per exercise. The latest strictly earlier workout wins, using workout ID ascending when starts
tie. Totals are unknown if any relevant value is missing, and comparison cards require a single
current occurrence and ready records. Exercise details combine targets/equipment, kind-aware
history, personal bests, recent sessions, instructions, private reviews, and read-only workout/set
notes. Attachments use managed URLs with renewal, image preview, and video playback.

## Exercises And Writes

Custom exercises use the shared entity editor. The manifest declares editors for `exercise` (with
`exercise-targets` and `exercise-uses-equipment`), `exercise-target`, and `exercise-equipment`; the
kernel editor save permits only those declared relationships and atomically saves the entity and
its outgoing links. `kind` is required and immutable. The creation hook adds library membership. Duplication copies visible properties and taxonomy links into a new custom
exercise. Standard and private taxonomies are visible through normal RyotQL scoping; target roles
are optional. Adding a target or equipment opens the kernel entity picker for that schema: visible
taxonomies, Fitness Catalog results not yet imported (importing one selects it), and inline creation
of a private target or equipment through its editor, where a target's `kind` is required.

Provider exercises are read-only in ordinary user editors, including private-provider exercises.
Provider refreshes own their canonical name and properties, including the source-derived `kind`.
Existing workout sets retain their recorded `exerciseKind`; a provider correction does not rewrite
historical set meaning or measurements.

The weekly `exercise-library` cron writes the Fitness Catalog targets and equipment and every Free
Exercise DB exercise as global entities, then the links each of those exercises has. A link write is
anchored on the exercise, because writing from the muscle would drop the links other exercises gained
meanwhile. The refresh only adds entries the server lacks. Pickers search these entities, so an exercise
needs no import before use.

### Recorded taxonomy and canonical metrics

Each performed exercise occurrence has one `workout-exercise` event owned by its exercise,
with `sessionEntityId` pointing to the workout. Sets join it by session, exercise, recorded kind, and
the immutable `occurrenceKey`. The anchor alone stores the current `exerciseOrder`. Templates do not produce these events. The editor commits occurrence evidence
with sets, preserves it across historical edits/reorder and removes it when the occurrence is
removed. Strong/Hevy import intents include occurrence events too.

The strict properties are:

```ts
{
  occurrenceKey: number; // nonnegative integer scoped to this workout
  exerciseOrder: number; // nonnegative integer
  exerciseKind: ExerciseKind;
  targets: { entityId: string; role: "primary" | "secondary" | "stabilizer" | null }[];
  equipment: string[];
}
```

`policy.workout-exercise` captures applicable effective taxonomy links on creation, reading its
batch's exercises 100 per query and paging the links of any exercise with more than 100; it allows updates, whose
immutability the kernel event group enforces. Replacing an occurrence's exercise deletes its anchor
and creates a new one so the replacement's taxonomy is captured, recreating its kept sets with their
original times; position-only moves update it. All target/equipment IDs are declared `entity-id` references, so ordinary backup
dependency discovery, restore remapping, user-data rewriting and provider retention see them.
The event owner participates in exercise merge; the session reference participates in workout
deletion. There is no per-set copy of the taxonomy.

V1 conversion writes this schema directly, once per performed exercise position, using the
exercise's taxonomy at export time as the frozen assignments.
An occurrence's `occurredAt` is always its workout's start, so period queries can bound
occurrences and their sets through the event time index; this is not timed-set evidence.

`fitness-metrics.ts`, `workout-list-recipes.ts` and `analytics-recipes.ts` define shared metrics.
Metric definitions carry either a fixed unit or a converted measure; `displayMeasure` in
`workout-units.ts` is the only storage-to-display unit converter.
Analytics totals expose active-duration and energy coverage, entries separately from readings,
and personal-best awards separately from awarded sets. Missing active duration remains null;
planned rest and set duration are separate quantities. Weight volume uses the existing kind-aware
projection in kg × repetitions. Award and volume totals sum the projections that are current.
Historical rankings and performed-work muscle displays read retained occurrence evidence, never
current exercise links. Target weights are primary/untyped 1, secondary 0.5 and stabilizer 0.
Rankings expose sets, exercise occurrences and distinct workouts separately. Each is one grouped
aggregate over the period's occurrences, unnesting recorded targets or equipment, ordered by weighted
sets with a grouped cursor; taxonomy without performed sets in the period is not listed. Set and
occurrence periods and buckets read the occurrence `occurredAt`; workout counts, durations, hours
and drill-downs read the workout `startedAt` property. All-time totals omit range bounds. Coverage
reports sets whose taxonomy came from a legacy export.

Analytics recipe factories accept plugin `reference`. Stable selections become flat typed arguments
through `reportingArguments`; historical rankings also bind `kind` (`targets`, `equipment`, or
`exercises`). Reporting boundaries resolve from the execution clock and account reporting timezone
on the server. Home, workout summaries, and measurement ranges share those expressions. Muscle
totals key by entity ID, so equally named targets remain separate.

### Analytics query API

`shared/analytics-recipes.ts` exports the production static recipes below.
`client/analytics/queries.ts` uses the SDK's reported, compared, paged and consistency constructors
with the stable `ReportingSelection`. The client resolves display metadata from the response
execution clock and account time zone, matching the server-bound recipe expressions. The exact
plugin `reference` remains part of the cache key. Root cursors and limits use request `pages`.

| Recipe                             | Additional input                           | Result                                                                           | Named queries |
| ---------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------- | ------------- |
| `fitnessAnalyticsTotalsRecipe`     | optional `filterId`/`filterKind`           | Counts, entered measurements, derived metrics, missing-data and processing state | 5             |
| `fitnessAnalyticsTrendRecipe`      | `metric`, optional `filterId`/`filterKind` | Sparse buckets with observations, known values and processing state              | 3             |
| `fitnessWorkoutStartsByHourRecipe` | optional `filterId`/`filterKind`           | 24 reporting-timezone bins of workout starts                                     | 1             |
| `historicalFitnessRankingRecipe`   | `kind`, optional `filterId`/`filterKind`   | 100-row cursor page of retained-taxonomy counts and weighted sets                | 3             |
| `fitnessAnalyticsWorkoutsRecipe`   | optional `filterId`/`filterKind`           | 100-row cursor page, newest workout start first                                  | 1             |
| `fitnessMeasurementTrendRecipe`    | `metricId`                                 | Sparse average buckets with reading count and metric unit                        | 1             |
| `fitnessMeasurementReadingsRecipe` | `metricId`                                 | 100-row cursor page of readings, unit, occurrence time and entry ID              | 1             |

Client `filter` is `{ kind: "exercises" | "targets" | "equipment", id }`; recipe arguments flatten
it to `filterKind` and `filterId`. It filters sets and their
workouts; measurement counts in the totals remain independent of workout filters. Trend metrics
are workouts, sets, volume, repetitions, distance, active duration, recorded calories, set duration,
planned rest and personal-best awards. Units come from `fitnessMetricDefinitions`.

Workout trends and hours use workout starts even when imported set timestamps are fallback values.
Measurement trends use reading times and keep metrics separate. Missing buckets remain absent;
recorded zero remains zero. Trend and summary queries run the previous period as a second recipe
execution with `comparisonSide: "previous"`, inside the same client query, and skip it when the selection
has no previous period. Trend queries are capped at `REPORTING_BUCKET_LIMIT`. The client lays sparse
buckets onto the shared `calendarBuckets` grid. The generic reporting expressions select grouping
from the server clock and calendar boundaries, coarsen to the bucket limit, and group all-time by year. Paged results use `useReportedPages`,
which preserves the first page's requested selection in cursor arguments. Drills use each result's
resolved selection, and charts use its execution time zone.

Processing state is one `"ready" | "pending" | "failed"` value from the shared RyotQL recipe helpers,
which read the fold backlog: a set is processing while the fold of its exercise, or an unfinished
rebuild of the Fitness folds, is pending or has failed. Analytics totals read it for the exercises of
the sets they aggregate and derived trend buckets for each set, so the state describes that period or
bucket; workout cards read it for that workout's sets and set rows for their own set.
Values that exist are always shown; pending or failed state adds a note and never hides them. Screens
show one note from the processing query over the user's `workout-set` events, narrowed to one
workout or exercise on its screen. Queries refresh on
the kernel's projection page refresh when a fold job finishes.
Set queries join their occurrences by user, plugin, session, exercise, occurrence key, and recorded
kind. The session's unique occurrence keys keep the join one-to-one, and taxonomy filters reuse it.

The editor captures the workout event-scope revision before reading its source and rejects evidence that
disagrees with the original set owner/kind. The manifest's
session-scoped `eventGroup` keys anchors by `occurrenceKey` and validates unique `exerciseOrder`
positions. Sets match the anchor's exercise, key, and recorded kind. The kernel validates final state in the commit transaction, including
unique positions, nonempty anchors, immutable session/key/taxonomy/kind and retained set-to-anchor
identity. Atomic editor commands swap positions by updating anchors, replace exercises and remove the
last set with its anchor. Imports use the existing generic atomic event adapter and omit empty occurrences.
Standalone set writes require a matching anchor; adding a new occurrence or deleting its last set
requires an atomic command that includes the anchor. Before policies capture facts but do not enforce
cross-command cardinality. See [atomic event groups](../../kernel/backend/src/modules/events/README.md#atomic-event-groups).

`exercise-merge` accepts custom and provider-backed sources and requires distinct same-kind
entities. Only the caller's data moves; shared metadata, provider taxonomy and other users' data
remain unchanged. It returns one change set: `relationships.deletes` detach the caller's source
membership/taxonomy links, an `entities.merges` entry moves events/notes/collection membership, and
`entities.updates` replace the source in every workout template that references it, each against the
template as read. The kernel commits them atomically, so a template edited meanwhile fails the merge
as a `changes-conflict`. A merge touching more templates than `CHANGE_SET_LIMITS.entityUpdates`
is rejected, as are a merge into itself, a missing exercise, and exercises of different kinds, each with
a `rejection.exercise-merge.*` message. The client blocks merging an exercise used by the active workout/template draft.

Exercise note operations require a visible exercise and a `review` event on that schema, not merely
the shared review slug, and refuse a missing one with a `rejection.exercise-note.*` message. Notes are reviews without a spoiler flag: text is required, the rating is the
shared optional 0–100 `ReviewRating`, and the manifest's rating field is the shared review rating
field. Create, update, and delete return one event change as their change set; updates patch only text/rating through the shared review patch helper. Input text is
trimmed/bounded, while stored text remains unbounded for migrated notes. The exercise page shows and
enters note ratings in the user's kernel rating scale with the UI SDK rating components. `workout-delete` removes the workout, events, and
relationships, recalculates surviving exercise records right after the write, and leaves exercises/templates and
separately logged measurements intact. `workout-template-delete` removes the template and its
relationships, leaving workouts started from it intact. Collection additions preserve existing
membership properties.

Mutating inputs carry the stable `SubmissionEnvelope` identity and timestamp. Writers send editable
set properties only; the fold owns derived statistics and personal-best badges. Retried writes keep
their complete input, timestamp, and identity unchanged.

## Storage Units

Set measurements use kg, km, and seconds; workout energy uses kcal. kJ display multiplies by 4.184.
Display preferences never change stored units.

## Workout Preferences And Duration

Preferences belong to the exact user's Fitness installation, not kernel preferences or plugin
configuration. `userSettingsSchema` defines units, per-set-type rest defaults, sound/prompt/countdown
choices, and optional `weeklyWorkoutGoal`. Missing or null goal means unset. Other explicit null
choices are invalid; reset removes stored choices and restores schema defaults.

Optional exercise rest/duration overrides belong to the user's `in-fitness-library` relationship,
never a shared provider exercise. Missing/null overrides inherit; membership-only writes preserve
them. Rest precedence is explicit set/template choice, exercise override, then installation setting
and schema default. Zero disables rest. Duration display uses occurrence choice, exercise override,
then minutes; weight/distance/energy use occurrence choice, then installation/default units. Local
sound/prompt/countdown choices override installation defaults without changing saved values.

`activeDuration` is nonnegative whole seconds including ordinary rest but excluding explicit pauses.
Missing/null means unknown, not zero; timestamp elapsed duration is separate. New sessions sum
unpaused intervals and truncate once. Historical edits preserve recorded duration unless explicitly
corrected/cleared; repeats/templates do not copy it. Running timers, pauses, unconfirmed sets, and
collapse state remain draft-local. Session flow uses timestamps, not configured rest as elapsed rest.

## Measurements

Each user-owned `measurement-metric` has a name, stable key, and optional unit. Its
`measurement-reading` events carry value and occurrence time for analytics. Each submission or
import row creates a user-owned `measurement-entry` containing time and optional comment; its
readings reference it through `sessionEntityId`.
All Measurements uses only page-context name/icon and these
shared recipes:

| Recipe                           | Purpose                                                                                                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `measurementSummaryRecipe`       | Cursor-paged metrics with latest value/time, first reading, and pin time; takes no reporting range                                                                  |
| `measurementSeriesRecipe`        | Timezone-aware grouped averages and the range's reading count; absent buckets remain missing and recorded zero remains zero; metric batches respect the query limit |
| `measurementEntryListRecipe`     | Newest-first entry pages over all history, with all child pages loaded before display and month grouping                                                            |
| `measurementEntryReadingsRecipe` | Cursor-paged children of one entry, without a total-child limit                                                                                                     |
| `measurementPageReadingsRecipe`  | Cursor-paged children of every entry on a loaded page, loaded in one query                                                                                          |

The metric list, latest values, pins, and the reading log take no reporting range, so they are free.
Charts follow the reporting range entitlements through `client/entitled-range.ts`, shared with the
Workouts summary: without Pro, All Measurements opens on 1M and marks 3M, 1Y, and All as Pro;
with Pro it opens on 1Y. A query refused for a missing entitlement refetches the account, so a lapsed
subscription falls back to the free range. Home sparklines use 1M and are hidden for a pinned metric
without readings in that window.

Ranges through 1Y use daily buckets; All uses weekly buckets, coarsening to months or years for
long histories without dropping early readings. Buckets use the reporting timezone. Trend lines smooth bucket
averages. Loaded rows remain during pagination; malformed/repeated cursors fail rather than loop.
Pinned metrics define tiles and log columns, ordered by pin time. Pins are
`measurement-metric-pinned` relationships to the Fitness Library. Pin requests matching current state
return no changes; the limit of three is checked before the change set is built, not enforced atomically across concurrent
requests, and a pin past it is refused with `rejection.measurement-metric.pin-limit`. Metric creation returns the metric as the root entity and, while the caller has fewer than two metrics, the pin
relationship from it to the Fitness Library in the same change set; imports do not pin.

`MeasurementComposer` is shared by the page and live workout editor. It accepts one timestamp,
per-metric finite values (zero included), and an optional comment. Empty values are skipped; at least
one is required. An unchanged timestamp retains seconds. Forms retain input on validation failure
or a refused submission and close once the kernel accepts the write. Live readings save independently and survive workout discard;
historical/template editors do not offer logging.

Measurement and workout-time forms use the UI SDK `DateTimeField` and `useDateTimeInput` in the
device's named timezone. Nonexistent local times are rejected. Repeated times show both UTC offsets; edits within the original local date preserve its
offset when valid, while other ambiguous times require an occurrence choice. An explicit choice
overrides the original offset.

`measurement-reading-log` validates every metric's schema/visibility and returns one change set: the entry as
the root entity and one reading event per value (at most 100) in its session. The log, edit, and delete forms hand their write to the
kernel's background submissions and close once it is accepted; the shell tray reports the outcome and
offers Retry, which resends the same input and idempotency key so the operation returns its stored
result without duplicating the entry or its readings. The change set commits atomically, so a log is saved
completely or not at all. Exercise note create, edit, and delete use background submissions too.
Workout deletion stays a foreground write because the page navigates away only after it succeeds, and
workout time correction stays foreground because its `changes-conflict` failure and refusals must
reach the form.

Update/delete resolve the caller-owned entry by ID. Update reads the entry's event-scope revision, loads all
children (including imported entries larger than 100 values), validates event and metric schemas/visibility, and
returns one change set: the entry update with its expected name, properties and `updatedAt`, updates of kept
readings, creates of added values, deletes of cleared values, and a scope baseline, so a concurrent edit fails the
commit as `changes-conflict`. Delete returns the entry's entity delete, which cascades to all session children,
including children the client has never loaded. A missing entry or metric is refused with
`rejection.measurement-entry.missing` or `rejection.measurement-metric.missing`.

Metric creation uses shared normalization and canonical units for known keys; empty normalized names
and incompatible units fail. Unknown keys may have custom units. Client duplicate detection is not an
atomic server uniqueness constraint. Import reuse requires both normalized name and key.

## All Workouts

The `workouts` page uses page-context name/icon, URL-backed layout/search, and shared
`workout-list-recipes.ts` recipes:

- `workoutCardsRecipe` pages newest workouts with server aggregate counts/volume and bounded sets for
  best-set previews. Comparison origin is the repeated workout or latest earlier use of the template.
- Comparison/target recipes batch data for loaded workouts; muscle totals exclude stabilizers.
- `workoutWeeksRecipe` aggregates the loaded span with the same search and filter, preserving
  complete week totals across split pages. The cards, count, and weeks recipes take an optional
  request filter resolved against the workout browse declaration; the summary recipe ignores search
  and filters.
- `workoutSummaryRecipe` compares selected rolling periods and supplies personal bests and daily
  consistency totals. 7D and 1M are free; 3M and 1Y follow the reporting range entitlements through
  `client/entitled-range.ts`. `workoutCountRecipe` counts all matches on demand.

Cards, rows, and tables share the same model and entity presentations. They prefer recorded active
duration, otherwise explicitly labeled elapsed duration, and apply display units. No origin means no
comparison.

Filters (started, exercise count, exercises, sets, personal records, template, collections) use the
SDK filter UI and URL state. `client/workouts/filters.ts` declares the fields and compiles the filter
on the client, because plugin `shared/` code may only import plugin-kit and cannot reach the filter
compiler. The Exercises field is a `session-event` field over `workout-set` events on `exercise`
entities.

### Calendar Source

`manifest/calendar-sources.ts` contributes the kernel Calendar source `workouts`: the user's workouts
(not templates) at their `startedAt` instant, captioned with a plural message over the distinct exercise count from
`workoutTotals`. It has no art or done mark.

## Home

`fitness-home` serves `/`. Without workouts it shows setup progress for goal, workout, template, and
measurement plus import sources. Otherwise independently loaded/retryable panels show:

- A resume-only banner for a device draft; discard remains an explicit editor action.
- Weekly goal/progress and streaks; goal links open the exact plugin's preferences.
- Latest workout with repeat/template actions, pinned measurements, and the shared logging dialog.
- Templates ordered never-used first, then least recently used, with exercise-target chips.
- Muscle activity over seven days: primary targets count 1, secondary ½, legacy untyped links 1,
  stabilizers excluded. Last-session age considers all roles; never-trained targets remain visible.
  Targets are listed once and merged with one grouped aggregate over occurrences unnested by
  recorded target, timed by occurrence start without a workout join.
- The five newest personal-best sets and the count of awarded sets performed in the last 30 days.

## Imports

Imports append history; separate runs may duplicate earlier activity. Generic reporting, replay,
and cancellation contracts belong to [imports](../../kernel/backend/src/modules/imports/README.md).

- Strong supplies source duration as active duration, truncated once, with end time derived from it.
  Excluding pauses is a source assumption, not verified evidence.
- Hevy preserves start/end and leaves active duration unknown: the export has no duration/pause
  evidence.
- OpenScale turns each dated row into one measurement write item. Numeric columns reuse/create
  metrics by normalized label/key and create readings at the row time with its comment. Known keys
  use canonical units; shared property builders also serve interactive writes. A valid date with no
  numeric value is unsuccessful. Row counts are measurements, not individual reading counts. The
  admitted export timezone interprets local timestamps; explicit UTC offsets preserve their instant.
  Nonexistent daylight-saving times fail per row; repeated local times use the earlier occurrence,
  matching the workout importers.

## Workout Editor Contracts

The workout editor reads its preferences from the user's defaulted plugin settings
(`client.userSettings`, decoded with `WorkoutPreferenceSettingsSchema`) and Pro availability from
the account.
`exercise-override-update` returns one `in-fitness-library` relationship upsert that changes only the caller's membership fields; setting a field to null
restores inheritance, while omitted fields stay unchanged. An exercise missing from the caller's library is refused with
`rejection.exercise-override.missing-exercise`.

`workout-editor-save` creates/updates workouts and templates. Baselines and source exercise positions
preserve occurrence/event identity across reorder. The scope revision in the baseline also fences retained sets that a reorder leaves
untouched. Draft encoding and baseline decoding bound
decompression to 128 KiB; encoded drafts and uncompressed complete save inputs have separate 64 KiB
budgets. The draft's retained submission freezes data, baseline, ID, and timestamp, including across
settings changes. The operation reads only and returns the entity, sets, relationships and any
new-workout completion event as one change set, which the kernel commits atomically; asset uploads are
separate, and the client takes the saved workout's ID from the commit's root entity. A baseline that is
gone, or a recorded occurrence that no longer matches the baseline's sets, fails with
`StaleBaselineError`; other stale baselines fail the commit through the entity update target,
`expected` set IDs and scope baseline. Both reach the client as `changes-conflict`. An invalid save or
a forbidden managed asset is refused with a `rejection.workout-save.*` message; the output is
success-only.

New sets need not be confirmed: creates and historical edits save unconfirmed sets at their supplied
time, while the live editor requires confirmation before finishing. Templates store plans without
execution events. Results distinguish completion and validation; Pro gates fail as entitlement
errors and a stale baseline as the client's `changes-conflict` error, which the editor reports as a
conflict. A known business rejection or a read-only frame unlocks edits; uncertain transport results
retain the immutable retry.

Finishing never needs the network: the frozen submission is persisted on the device before it is
sent, using the context and exercises the open editor already loaded. Until the kernel answers, the
editor and the home banner show the workout as waiting to save. The editor resends the identical
submission when it loads the draft, when the device comes back online, and when the page becomes
visible again; the idempotency key makes every resend return the first commit's result. A
submission older than six days, a day inside the kernel's replay window, is never resent: the
editor reports that the save can't be confirmed and offers Save again, which releases the
submission and freezes a new one with a new key, or Discard. Device storage is per user, so a
pending workout never reaches another account.

Historical edits preserve timestamps. `workout-time-correction` separately changes start/end in
one change set, guarded by the workout's expected baseline and event-scope revision, that also moves every occurrence of the workout to the new start, and only
sets/clears active duration explicitly, retaining unchanged precision. Free historical edits
preserve protected notes/media and may remove them; adding/changing requires Pro. Template changes
and replacement remain Pro-gated.

Complete source recipes page sets and load selected exercises, membership overrides, and source links.
Unavailable exercises or malformed records block hydration without discarding the baseline. Picker,
taxonomy, and Previous/history reads are not Pro permissions.

One controller per client runtime owns immediate input, ordered device persistence, and active-screen
wake demand. Live progression/rest recovery is draft-owned; historical/template modes start no
execution clocks. Finish reviews included/omitted sets before freezing input. Entry routes check
device recovery first: an existing draft requires Resume or explicit Discard, even when Pro creation
is unavailable. Successful entry replaces the action route with `/workout-editor`; successful save
clears the draft before navigating to the saved entity.

Personal media belongs to the workout or exercise occurrence, never the set. Permanent locators stay
in `exerciseMedia` by exercise order, or in template exercise entries. Drafts track newly uploaded
assets for best-effort abandonment cleanup, never delete loaded attachments on cancel, and retain
pending submission media unchanged. Navigation waits for uploads and persistence. Store locators,
not signed preview URLs.

The Fitness Library picker owns selection, filters, sorting, and device-local presets. Provider
search returns IDs that Fitness reloads and checks for eligibility. Create manually closes the picker
and opens the named exercise editor. Cancelling either picker or workout does not remove already
added library exercises.

### iOS Live Workout Activity

The live editor uses the draft ID as activity key and publishes persisted projections through a
coalescing ordered queue independent of draft persistence/save. It does not start activities for
drafts at least eight hours old, ended/submitted drafts, or ended/dismissed keys. Cards show progress,
timers, and optional next-set targets, not notes, media, or separate measurements. Saving ends with
frozen final duration/count/volume for 30 seconds; discard ends immediately. Host/platform behavior
belongs to the [kernel client](../../kernel/client/README.md#ios-live-activities).

## Automations

- Required user-scoped exercise creation/provider-import hooks upsert Fitness Library membership;
  workout imports include the same link. All Exercises lists members only.
- `fitness.workout-created` handles API-created completion events, excluding import causation, and
  returns a `workout.created` signal built from immutable event evidence. The notification formatter
  reads inline signal data and returns its message as a change-set notification; it has one attempt
  and never retries uncertain external delivery automatically.
- `policy.workout-set` validates a batch against captured exercise/workout references, requires a
  valid workout `startedAt`, and uses `confirmedAt` for occurrence time when present. Otherwise it
  preserves the supplied event time. It preserves recorded exercise kind or fills it from the exercise.
  Writers use workout start for new untimed historical sets. Source schemas reject computed fields.
- `fold.exercise-records` folds `exercise` subjects over their `workout-set` events, with
  `entityProperties` naming only the workout's `startedAt`, so a workout's new start replays the
  exercises whose sets it holds and no other workout or exercise change folds anything.
  `backend/exercise-records.sandbox.ts` writes statistics and badges per recorded kind as projections,
  right after each write that changes a set. Sets order by occurrence, workout start, workout, occurrence
  key, set order and ID, and the value holds every personal best in that order. A full replay reads
  every set; `backend/exercise-records.ts` updates from a change list instead, keeping the bests
  before the earliest change and reading only later sets whose candidate lies between the maximum
  there and the largest changed candidate (none when no changed set sets a best). It replays when an
  added set's workout is missing. A run counts the sets of its replaying exercises and reads them
  packed into pages. Both reads are static recipes in `shared/workout-record-recipes.ts` routed by
  `foldSubjectEventPredicate`. A value stays visible while its revision is active; pending
  or failed status is shown until processing finishes.

Domain recipes author static documents with typed flat parameters. Factories configure plugin
identity and schemas; runtime IDs, lists, filters, searches, and reporting choices remain arguments.
Requests carry root paging. Reporting date windows, comparison offsets, account timezone, and
calendar-aligned grouping share the generic `reporting-parameters` helper with Media. Measurement
series use static metric and grouped-average queries in batches of two metrics. The averages are
not paged: the kernel returns every group or fails above `MAX_PAGE_ROWS` (1000) groups. Batch size is
floor(1000 / REPORTING_BUCKET_LIMIT), so two complete 366-bucket histories fit while three could
require 1098 rows. The client drains every metric batch; selected metrics are never dropped.
Truncated metric metadata fails instead of returning partial history. Extraordinary all-time spans
can exceed the group cap even with yearly grouping and fail explicitly.

`manifest/queries.ts` declares workouts, workout-detail, exercise-history, personal-bests,
analytics-totals, analytics-trend, analytics-ranking, measurement-metrics, and measurement-series using
these recipes.
Entity-browser saved views declare browse controls and a ranked `librarySearch` query using the same
search parameter and summary expressions as their source selection.
