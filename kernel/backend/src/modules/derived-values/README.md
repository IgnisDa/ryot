# Folds

`modules/derived-values` runs folds and owns `derived_value`. A fold is a read-only plugin script
declared in the manifest's `folds` section, one entry per subject entity schema; that schema's
entities are its subjects (see [events](../events/README.md#source-facts-and-derived-values) for
routing an event to a subject). Derived state is keyed by the declaring plugin, so folds of several
plugins keep separate state for one entity.

Each schema a fold names, its subject, input events and read entity properties, has an owner: the
plugin itself, the kernel, or a declared dependency. `DefinitionCatalog.forUser` resolves a
dependency to the user's ready listed plugin of that package, and marks a fold `unresolved` when one
is missing (`dependency`) or lacks a schema or property the fold names (`schema`); only resolved
folds of effective plugins are routed. A fold _owns_ its subject when the subject schema is its
plugin's own; a fold of a kernel or dependency subject is a _dependent_ fold. An unresolved fold is
_dormant_ for the user: it is not routed, and its next rebuild deletes its outputs (see
[Revisions and replays](#revisions-and-replays)).

## Contract

A run folds up to 25 subjects of one fold, within a 1 MiB input. `FoldInput.subjects` gives each
subject:

- `subjectEntityId` and `value`, what the fold returned last time;
- `absorbed`: values of subjects merged or restored into this one;
- `changes`: `null` for a full replay, in which the fold reads the subject's history, returns every
  output and the kernel replaces all of the subject's rows. Otherwise one `{ before, after }` per
  changed event: the event as it was when a write first changed it after the last fold, and as it is
  now, each `null` outside the subject. Images carry the event's ID, revision, entity, session,
  schema slugs, occurrence, order key and order creation time, and properties.

A change list that does not fit is dropped, so the subject replays; a value and absorbed values that do
not fit fail the fold.

`FoldOutput.subjects` holds exactly one result per input subject:

- `value`: its own state, at most 256 KiB;
- `refresh`: when its outputs next change with no write, `{ date }` (the start of that day in the
  user's reporting time zone) or `{ instant }`; omitted when they never do;
- `events` and `relationships`: projected properties of the subject's events and of the user's links
  from it;
- `rollups`: rows by row key, a key the fold chooses such as an event ID, each holding at most one
  row per rollup the fold declares;
- `changes`: at most 500 `EventChange` items naming existing entities. These fold-owned events skip
  before-policies and after-hooks.

A dependent fold writes only its subject's own state: `writesOnlySubjectState` requires its
`events`, `relationships` and `changes` to be empty, so the subject owner's events, links and their
projections stay the owner's, and a result that writes them fails the run.

`defineFold` (`@ryot-io/plugin-backend-sdk/folds`) declares a fold's subject entity schemas with the
properties each reads, its event inputs, and its rollups, each schema qualified by its owner;
`ryot plugin build` writes one manifest `folds` entry per subject. It builds the run from a `load`
that reads once for the run's subjects, `replay` and `update` handlers, and a value schema that decodes stored values strictly. `foldSubjectEventPredicate` and `foldEventImageSelection`
(`@ryot-io/ryotql-recipes/fold-events`) read a list of subjects' events with the kernel's routing and
image shape; `foldEventSubjectSelection` and `foldSubjectRows` group them by subject, and
`readFoldSubjects` packs subjects into pages by their event counts.

With a change list the fold returns only outputs that changed; the kernel deletes the outputs of
deleted events and departed links, upserts the rest, and skips unchanged rows. A returned row key
replaces that key's rollup rows, so a rollup it no longer carries loses its row and a key returned
with none loses them all; keys it does not return keep theirs. A replay's rows replace all of the
subject's. Each output is validated against its target, a rollup row against its declaration (every declared dimension and
measure by name, counts as non-negative integers), and one invalid result fails the run. When results
return `changes`, the kernel applies them and folds the subjects they changed once more; a subject that
asks for changes again is marked `failed`, so a fold settles in at most two runs.

Subjects of the same user and fold share runs: their stored state is read in one statement and their
inputs are packed first-fit by decreasing size within the input bound and subject limit.

## When a fold runs

No fold runs inside a transaction. Each write transaction's `WriteTransaction` records, through
`writeState`, the image of every event it creates, updates, deletes or moves before it first changes
it, and the properties an entity update changed. Before the event-group check, the kernel routes each
event's old and new images to their subjects, one per plugin that folds the event, and queues them:

- the subject's change list goes to `derived_change`, one row per event; a later write keeps the first
  image and bumps the row's `version`, so lists coalesce;
- a subject without a row, a merge, or a change to an entity property the fold declares in
  `entityProperties` sets the subject's `replay` flag instead; other entity changes fold nothing;
- a relationship insert, update or delete, a fold request and a passed refresh mark the subject with
  no change; a relationship marks its source entity;
- the subject row becomes `pending` with a new `revision`, and a `fold` job of up to 25 subjects of
  one user and plugin is queued; jobs run four at a time.

**Interactive commits** fold the subjects of folds that own them right after commit, on the
interactive lane, and respond once that fold has written, so a save normally returns its derived
state. Their jobs wait ten seconds and usually find nothing left. A fold that fails leaves the write
committed and the subject `pending` for its job. Dependent folds never run in the writer: their jobs
are queued to run at once. **Background-lane writes** (imports, integrations, async hooks) and
provider population only queue.

A fold, from a commit or a job:

1. Reads its pending subjects' rows, absorbed values and stored changes without locks. A change whose
   images are equal drops out. A subject replays when its row has `replay` set, it holds absorbed
   values, or its change list exceeds 500 events or the input bound.
2. Runs the script with no transaction open.
3. In a short transaction, locks the subjects' entity rows (as every event write does first) and
   subject rows, and writes each subject whose `value_version` is unchanged; of two folds that read a
   subject together, one writes and the other runs again. A written subject consumes exactly the
   absorbed values and changes it read; changes written since stay pending. It becomes `ready` only if
   no write marked it since the read, and otherwise replays next, since its host reads may have seen
   part of that write.
4. Applies the changes the results ask for in that transaction and folds the subjects they changed.
   A subject that asks again while only that fold's own writes marked it is marked `failed` and
   `replay`.

A failing job of several subjects requeues each subject alone; a single-subject job retries eight
times, one second apart, then marks the subject `failed` and `replay`. A job that wrote derived state
publishes the derived-data-updated hint (see
[entity interest](../../../../client/src/modules/entity-watches/README.md)). A fold request queues a
fold with no change for the user or, with `all-users` scope, every user with a subject row.

### Refreshes

A subject's `refresh` is stored on its row, resolved like a signal schedule's due time (`dueFrom`):
`refresh_at` is the instant, or the start of the date in the user's reporting time zone, and
`refresh_on` keeps the date so a time-zone change resolves it again.

A preference write that changes the reporting time zone locks the user row and calls
`FoldMarks.resolveTimeZone`, which resolves those refresh times and the days of timed rollup rows in
the new zone. A fold's write transaction reads the zone `for share` before it locks entities and
subject rows, so it waits for such a change or holds it off until its rows are written: locks go user,
entity, then `derived_value`. The frequent cron takes up to 500
subjects whose `refresh_at` has passed, earliest first, clears their refresh and queues folds with no
change ahead of other fold jobs. A subject whose refresh fold fails keeps its value until a write folds
it again.

## Revisions and replays

`derived_fold_signature` records each user's fold signature per plugin: each fold the plugin can run
for the user with its declaration and rollups, script hash, the definitions of the event schemas it
folds and of the entity properties it reads, whatever their owner, resolved among the user's plugins,
plus the plugin's projected relationship schemas with their keys. Event projections count only for
the plugin's own event schemas, since a dependent fold never writes another owner's. A dormant fold,
and every fold of a hidden plugin, is left out, so hiding a plugin rebuilds it once, settling its
subjects as a dormant fold's are, and showing it replays the writes made meanwhile. A missing row stands for a plugin with nothing
that folds.

`FoldMarks.queueRevisionReplay` checks a user's plugin and the user's plugins whose folds name its
package: each whose computed signature differs from the recorded one rebuilds, and the new signature
is recorded, so checking again does nothing. A dependency's update thus replays a dependent only when
it changed a schema the dependent reads, and a fold that goes dormant rebuilds once, which deletes its
outputs, then replays when its dependency comes back. A disabled user's scripts cannot run, so the
check skips the user until enabling rebuilds its folds.

Every revision activation, system or private, queues a `fold-revision-replay` job for the plugin in its
transaction; activations while one is queued share it. The job pages through the plugin's ready
installations and checks each user in its own transaction under that user's shared ingestion lock,
skipping an installation that is no longer ready or a plugin that has activated another revision since.
An installation that becomes ready through its lifecycle job is checked when it completes, and hiding,
showing or uninstalling one checks it in that transaction, which settles its dependents' folds for that
user alone. A dependency update that removes a schema or property a fold names is never refused; the
dependent shows `needsUpdate` (see the [plugins README](../plugins/README.md)).

Restoring a backup, enabling a disabled user and the legacy data migration always rebuild.

`FoldMarks.queueRebuilds` starts rebuilds and records the signatures they run under, so a restore
leaves them consistent with the restored data. In the caller's transaction it locks the
subjects' entities and then their subject rows, each in one sorted statement as writers lock them,
marks the rows `pending` for a replay with a new revision, records each rebuild in `derived_rebuild`
(`pending`, with a revision each new rebuild bumps) and queues a `fold-rebuild` job per user and
plugin. The job discovers subjects from the events of the schemas its resolved folds read, whatever
their owner, its projected relationships and existing subject rows in pages of 500 and queues
background replays; a subject row whose entity the plugin no longer folds, including one of a dormant
fold, is settled `ready` with its value, and its event, relationship and rollup outputs are deleted in
that page's transaction. The page that finds no more subjects deletes the record if no
later rebuild replaced it.

A recorded rebuild fails when no job of it is left to run, which `FoldMarks.failRebuilds` decides
from the job table: it marks `failed` every `pending` record with no queued or running `fold-rebuild`
job under its key. A job's last failed attempt calls it, excluding itself, so a newer rebuild queued
meanwhile keeps the record pending; the frequent cron calls it for attempts the backend stopped during,
which the worker's startup sweep fails without running their handler. Queuing, failing, completing a
rebuild and settling its unfolded rows publish the derived-data-updated hint at commit, and
`derived_rebuild` writes record data changes like `derived_value` writes.

## Storage and reads

`derived_value` rows are keyed by user, plugin, kind and target, and `derived_change` rows by
subject, user, plugin and event. `derived_value` holds the subject's row (`kind = 'subject'`: `value`, `status`, `revision`, the
fold-only `value_version`, `replay` and its refresh time), one row per event or relationship output,
and transient `absorbed` rows, each with its subject. `derived_change` holds each
subject's change list until a fold consumes it.

A relationship output also stores its relationship schema slug and, when the schema's projection
declares `keys: { filter, sort }`, the validated value's filter property as `filter_key` and its sort
property as `sort_at`; a key whose property is absent is null, so it matches no filter and sorts last.
`derived_value_key_idx` orders them by user, plugin, schema, filter key, sort key descending, subject
descending and relationship, and `derived_value_unsettled_idx` holds the subject rows that are not
`ready`.

`derived_rollup` holds one row per subject, row key and declared rollup, keyed by user, plugin,
rollup slug, subject and row key, with the row's dimensions and measures in their declared slots, `at`
for an instant and `day`, the reporting day at UTC midnight: the date itself, or the day of `at` in
the user's reporting time zone, computed as RyotQL's `localDate` would. Undated rows have neither. A
rebuild deletes the rows of a subject its plugin no longer folds, and deleting the subject's entity,
the user or the plugin deletes them.
`derived_rollup_day_idx` serves a rollup's rows of a period by
user, plugin, rollup and day.

RyotQL exposes `event.projection` and `event.projectionStatus`: `ready` once the subject has folded,
`pending` while it waits, `failed` after a failed fold, and `none` without a declared projection.
`relationshipProjection` reads relationship outputs with their keys, so a list filters and pages by the
key index, and `foldBacklog` lists the user's `pending` and `failed` subjects plus one row with a null
`entityId` for each recorded rebuild, which stands for the subjects it has not queued yet. `rollup`
reads the user's rollup rows.
Backups export subject fold state in `fold-values.ndjson`, paged by entity and plugin; restore and merge remap its IDs through
absorbed state before refolding, and projections and rollups are rebuilt.
