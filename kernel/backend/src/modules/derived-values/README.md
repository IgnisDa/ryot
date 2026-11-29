# Folds

`modules/derived-values` runs folds and owns `derived_value`. A fold is a read-only plugin script
declared on an entity schema; its entities are its subjects (see
[events](../events/README.md#source-facts-and-derived-values) for routing an event to a subject).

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
- `changes`: at most 500 `EventChange` items naming existing entities. These fold-owned events skip
  before-policies and after-hooks.

`foldSubjects` (`@ryot-app/plugin-backend-sdk/folds`) builds a run from `replay` and `update` handlers
and a value schema that decodes stored values strictly. `foldSubjectEventPredicate` and
`foldEventImageSelection` (`@ryot-app/ryotql-recipes/fold-events`) read a subject's events with the
kernel's routing and image shape.

With a change list the fold returns only outputs that changed; the kernel deletes the outputs of
deleted events and departed links, upserts the rest, and skips unchanged rows. Each output is
validated against its target, and one invalid result fails the run. When results return `changes`,
the kernel applies them and folds the subjects they changed once more; a subject that asks for changes
again is marked `failed`, so a fold settles in at most two runs.

Subjects of the same user and fold share runs: their stored state is read in one statement and their
inputs are packed first-fit by decreasing size within the input bound and subject limit.

## When a fold runs

No fold runs inside a transaction. Each write transaction's `WriteTransaction` records, through
`writeState`, the image of every event it creates, updates, deletes or moves before it first changes
it, and the properties an entity update changed. Before the event-group check, the kernel routes each
event's old and new images to their subjects and queues them:

- the subject's change list goes to `derived_change`, one row per event; a later write keeps the first
  image and bumps the row's `version`, so lists coalesce;
- a subject without a row, a merge, or a change to an entity property the fold declares in
  `entityProperties` sets the subject's `replay` flag instead; other entity changes fold nothing;
- a relationship write, a fold request and a passed refresh mark the subject with no change;
- the subject row becomes `pending` with a new `revision`, and a `fold` job of up to 25 subjects is
  queued; jobs run four at a time.

**Interactive commits** fold their subjects right after commit, on the interactive lane, and respond
once that fold has written, so a save normally returns its derived state. Their jobs wait ten seconds
and usually find nothing left. A fold that fails leaves the write committed and the subject `pending`
for its job. **Background-lane writes** (imports, integrations, async hooks) and provider population
only queue.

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
`refresh_on` keeps the date so a time-zone change resolves it again. The frequent cron takes up to 500
subjects whose `refresh_at` has passed, earliest first, clears their refresh and queues folds with no
change ahead of other fold jobs. A subject whose refresh fold fails keeps its value until a write folds
it again.

## Revisions and replays

A revision install compares each plugin's fold signature (each fold's script hash and folded event
schema definitions, plus projected relationship schemas) with every revision the user's rows were
folded under. A difference, or a user with no folded rows, queues a `fold-rebuild`; otherwise the rows
move to the active revision as they are. Restoring a backup always rebuilds. A rebuild discovers
subjects from the plugin's events and projected relationships in pages of 500 and queues background
replays.

## Storage and reads

`derived_value` holds the subject's row (`kind = 'subject'`: `value`, `status`, `revision`, the
fold-only `value_version`, `replay` and its refresh time), one row per event or relationship output,
and transient `absorbed` rows, each with its subject and writing revision. `derived_change` holds each
subject's change list until a fold consumes it.

RyotQL exposes `event.projection` and `event.projectionStatus`: `ready` once the subject has folded,
`pending` while it waits, `failed` after a failed fold, and `none` without a declared projection.
Backups export subject fold state in `fold-values.ndjson`; restore and merge remap its IDs through
absorbed state before refolding, and projections are rebuilt.
