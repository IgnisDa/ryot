# Imports

This module owns import admission, durable execution, progress, failures, cancellation, temporary
artifacts, and domain writes. Every source normalizes its input into generic write chunks for the
kernel: a plugin's scripts, or, for the shared data document, the kernel's own `data-json` source.
Every chunk writes through the owning services.

A chunk carries one operation ID per intent and per failure, unique across the chunk. A failure's
`operationId` is the ID of the operation the plugin would have written had the record succeeded, so
issues and outcomes for failed records share the identity scheme of written records. The kernel
registers every ID of a chunk against its batch, so a second batch cannot reuse an operation.
A record a policy skips gets a `skipped` outcome and a warning issue whose `policy-rejected` reason
carries the policy owner's stamped message, so the run report shows the policy's explanation.

## The `data-json` source

`data-json` is a kernel source: uploads and Data webhooks share its admission (`data-admission.ts`),
and its run executes the source-zero kernel scripts `workflow.data-json` and
`import.data-json-chunks` like any plugin source's workflow, under the importing user's principal.
Admission decodes the document with the shared record decoders in `modules/data-records`, refusing
records with the `restore` fields only backup restore accepts, validates it
against the definitions available to the user (`validateRecords`), and stores it as entries in the
order the run writes them: the records validation refuses, then the others, each after the records
it references and, among those ready, entities before relationships before events, so consecutive
events share one commit. Each document key in a reference field is named as `{ runKey }`
(`mapReferences`). A record whose entry would not fit one chunk item is stored as a refused record, so only that record fails. The scripts read those entries a page at a
time and emit generic chunks: a failure per refused record, an item per entity, whose key becomes
its run key, an item per relationship, naming its entities and declaring its own key as run keys,
and the events of consecutive event records in shared items. Entities and relationships commit one
by one, so a chunk holds at most 50 of them and the run's progress and cancellation advance in steps
of that size. A page's chunks are captured together and applied in order. Only a plugin source's apply results carry the confirmations of its attributed
events. A record whose dependency failed names
a run key no item committed, so it fails with `input-transformation-failed`. A kernel source's items
name the owner of the definitions they write, so they write only to definitions already available
to the user; a plugin source's items stay pinned to the plugin and its providers. Writes are
append-only and use the normal lifecycle hooks, so failed records do not roll back earlier ones.

An entity intent may declare a run key. The commit that writes its entity records the key in the
run's `key` import items, with the entity's ID, schema and item identity, so an intent of a later item
can name that entity by `{ runKey }` in any entity reference. Each chunk reads the keys it declares or
names in one activity and adds the keys its own items commit. An intent naming a key no earlier item
committed is recorded `unsuccessful` with `input-transformation-failed` and left out of its item,
which still commits, unless the item's events commit as an event group, which then fails whole with
that code. An item declaring a key another item already committed fails with that code; the item that
committed it is recognized by its identity, so a replay commits again as before. A subject named by
run key only identifies the record by `recordId`: an event group still needs a subject alias.

Consecutive items that only create events, none coalesced, about entities their run keys or event
subject IDs name commit as one independent-events change set in one activity, keyed by the first such
item's record, after one cancellation check. Every event keeps the identity, outcome and issue it
would have in its own item. An item its own commit would refuse as a whole, such as one with an event
of a declared event group, is left out of the change set and fails as it would alone. A failure of the
whole commit (a policy execution error, `mutation-conflict`, or `asset-forbidden` for an asset that
changed after preparation) fails every event of the batch, not only those of the item that caused it.

Each generic record's intents use item identities `<record>:<operationId>`, where `<record>` is
the ingestion identity of the subject entity's operation. Provider entities resolve in their own
activities first; the record's entities, relationships and events then commit as one change set in
one activity, under the command identity `<record>`. Its `importItem` commit holds the result in
the account's idempotency key under that identity, so an activity retried after its commit replays
the result instead of writing again. Before its providers resolve, a record is checked only against
the import's own rules: unique entity aliases, a subject alias and memberships naming one of them, an
`existingOnly` intent naming an entity ID or match, coalescing only for admitted integrations, and no
`global` scope for a private plugin. Its commit checks everything it writes under the plugin's
authority. An intent's `entityId` or `match` is resolved inside the commit: a found entity is kept
with an `unchanged` import item, and an `existingOnly` intent that finds none fails the record. A
provider-resolved entity whose intent also has a `match` is preferred by that match, so the one
name-matching rule decides whether it is used. The record's event schemas
decide how its events commit: a standalone record's events are independent creates with their own
outcomes, and a record with an event of a declared event group commits its events all-or-nothing,
which needs a user-owned subject and no coalesced event. Event preparation can span pages, but the
record commits atomically. Coalesced events commit afterwards, each in its own activity.

The transaction that records an item's result also records,
under the run's projection lock its `importItem` lock takes, the outcome and issue of each event the
commit did not write: `skipped` with the policy's `policy-rejected` reason, or `unsuccessful` with
`event-policy-failed` for a policy execution error and `database-commit-failed` otherwise. A
coalesced event's outcome is recorded the same way after its commit. A record its policies refuse
records its operations `unsuccessful` with the policy's `policy-rejected` reason. A record or run that
fails otherwise records its operations `unsuccessful` with its failure stage's code, and a generic record
with a failure records each intent that has neither a result nor an outcome `unsuccessful` with its
first failure's code, in one activity that reads the record's results and outcomes as sets.

Collection memberships commit in the record's change set, built by `CollectionsService`: each names
the user's collection by trimmed name, created with the record when no collection has that name, a
`member-of` relationship and its membership event. One activity per chunk reads the membership fields
of the chunk's existing collections; a membership those fields reject is left out of the change set
and recorded `unsuccessful` with `membership-event-failed`, while the rest of the record commits. A
failure inside the commit fails the whole record.

Source selection uses `{ owner, slug }`. Kernel Data JSON is
`{ owner: { kind: "kernel" }, slug: "data-json" }`; a plugin's same local slug selects only that
plugin. Entity, relationship, and provider references in documents also include their exact owner.
Events resolve through their parent entity. Generic-import children retain their source's original
trusted writer and revision; a plugin cannot borrow kernel or another plugin's domain authority.

```json
{
  "entities": [
    {
      "key": "item",
      "kind": "custom",
      "name": "Item",
      "entitySchema": {
        "owner": { "kind": "plugin", "pluginId": "local-plugin-id" },
        "slug": "item"
      },
      "properties": {}
    }
  ],
  "events": [],
  "relationships": []
}
```

## Root ownership and IDs

Every import run has one durable root selected by its persisted integration ownership:

- A manual source run is owned by `ProcessImportRunWorkflow`.
- An integration run is owned by `ProcessIntegrationRunWorkflow`, including integration
  finalization and optional continuous-error handling.

Both roots use the import run ID as their workflow execution ID and idempotency key. The sandbox
import workflow uses `${runId}-import`. These durable IDs let the backend address the correct root
after restart without retaining a process-local workflow handle.

`dispatchImportRun` is the only post-admission dispatch path for manual imports. It pins the import
workflow, stores durable source state, and starts the root workflow. A failure before dispatch owns
its rollback; after the run is admitted, terminal workflow handling owns status and cleanup.

## Settlement lifecycle

Every root settles its run through `makeIngestionLifecycle` (`ingestion-lifecycle.ts`). A settlement
prepares in one activity, which stops the run's writer and applies its batches, and finishes in
another, which records the requested status unless a competing transition won. An integration root
confirms applied batches with its source between the two, in the workflow body, because each
confirmation part is a sandbox workflow; an unconfirmed settlement retries after a durable pause. An
interrupted root settles `cancelled` and releases its retained artifacts; a body failure other than a
suspension logs the cause, settles `failed` with the failure's reason and releases them. A plugin
workflow or activity that rejects the run (`operation-rejected`) settles it as
`input-transformation-failed` with the plugin's stamped message as `detail`.

## Integration surface

Integrations reach this module only through `IntegrationIngestion` (`integration-ingestion.ts`),
which owns blocked delivery admission, release, expiry, start, cancellation, source issues,
confirmation and settlement of integration runs, plus `ingestion-lifecycle`,
`data-admission`, `retirement-service`, `service`, `script-host`, `layer` and
`runtime/recovery-cursor`. Account retirement also uses `ImportsRepository` inside its transaction
and `IngestionExecution` (`execution-service`). The services those Layers require (`capture-service`,
`workflow-pinning`, `runtime/source-state-store`), the operation identities in `outcomes`, and the
source and release schemas in `runtime/source-metadata` and `runtime/prepared-release` are public too. A boundary zone in the root `.fallowrc.json` enforces this, for other modules' tests as well.

## Cancellation

The cancellation endpoint verifies ownership and rejects completed or failed runs. It then:

1. Conditionally changes `pending` or `running` to `cancelling`. This flag is what cancels the run.
2. Interrupts the manual or integration root by its import run ID, so it stops without waiting for
   its next check, and returns without waiting for cleanup.

The run is checked for the flag before each record or batch of event-only records, so a server that
dies between the two steps
loses only the promptness. A repeated request interrupts again. The root then interrupts a source's
script and releases retained resources before conditionally changing `cancelling` to `cancelled`.

A cancellation received before the root starts is handled by the root's initial state transition:
it observes `cancelling`, performs cancellation cleanup, and never starts source work. A request for
a `cancelled` run changes nothing.

## State machine and races

The persisted state machine is:

```text
pending -> running
pending -> failed
pending -> cancelling -> cancelled
running -> completed
running -> failed
running -> cancelling -> cancelled
```

All competing transitions are conditional database updates:

- Start accepts only `pending`.
- Progress accepts only `running`.
- Completion accepts only `running`.
- Failure accepts only `pending` or `running`.
- Cancellation requests accept only `pending` or `running`.
- Cancellation completion accepts only `cancelling`.

The database therefore selects one winner when completion, failure, and cancellation race. A
workflow that loses a terminal transition preserves the winning state instead of overwriting it.
The transient `cancelling` state also prevents late progress and normal finalization from changing
the run while interruption and cleanup are in progress.

Record batches use `pending -> applying -> applied`. One conditional update starts a pending
batch; replay leaves applying and applied batches unchanged. Generic batch registration and start
share a transaction. Cancellation prevents new starts. Settlement interrupts a source's script when a chunk has started,
then reconciliation projects committed item results into immutable applied summaries. Pending
batches remain distinct from started work.

## Storage

`import_run` holds each run, `import_issue` and `import_activity` what it reports, and `import_item`
everything else a run produces, one row per `kind`:

- `payload`: an input the run stored. It is reserved before its bytes are written and published once
  they are. A retirement stops a write from publishing and removes the bytes; a run can only be deleted
  once its payloads are released, because nothing can find those bytes afterwards.
- `batch`: a chunk being applied, with its state, summary and operation IDs.
- `outcome`: what happened to one operation, when it did not simply succeed.
- `result`: what a committed write did, recorded in that write's transaction so reconciliation can
  count it.
- `key`: an entity or relationship committed under a run key, recorded in that commit's transaction.

A submission key, a `data-json` upload's or any webhook delivery's `Idempotency-Key`, lives in
`idempotency_key` with the request's digest and outlives the run it names, so retrying a submission
whose report was deleted does not import it again. A repeat with the same digest answers that run;
another digest under the key is a `submission-key-conflict`.

A plugin source's run may be started with an admission key, kept in `import_run.admission_key` and
unique per user and source. Starting again with that key returns the run once its plan is pinned, even
when the source is no longer ready, and aborts and replaces a run that never finished admission, as
recovery would. Deleting the run frees its key. A `data-json` submission is identified by its
submission key instead.

## Chunks

An import writes in chunks, in the execution of the source script that sent them. Each chunk's steps
run in a step scope named after its batch. An applied batch is the cursor: a replay skips it, and its
steps are then forgotten, so resuming a long import loads only the chunk in progress. What later
chunks need from it, the entities and relationships it committed under run keys, is in the run's
`key` items.

## Partial results

Cancellation is not a transaction-wide rollback. Generic chunks commit incrementally, so entities,
events, collections, relationships, and other items committed before interruption remain. Existing
item failures and the latest persisted counters also remain. Final cancellation preserves those
partial results, records `finishedAt`, clears a run-level failure reason, and changes the run status
to `cancelled`.

## Resource cleanup

Manual import admission can own a pre-registered sandbox workflow pin, durable source state,
claimed uploads, materialized input artifacts, and retained artifact references. Normal completion,
failure, and cancellation release these resources through durable activities:

- Release the sandbox workflow registration and its revision/configuration pin when the root no
  longer needs it.
- Release the orchestration and dispatch references that keep sandbox artifacts alive.
- Remove claimed durable source state.
- Delete claimed temporary uploads.
- Remove generated sandbox artifacts after their consumers release them.

Cancellation interrupts the plugin's script before the root finishes this cleanup. Best-effort cleanup is
idempotent, and artifact expiry remains a leak safeguard rather than the normal lifecycle. This work
can leave a run in `cancelling` briefly after the request succeeds.

Admission failures use the same ownership boundaries. Before workflow start, the dispatch path
removes uploads and source state and releases a pin that it newly registered. Once durable execution
starts, the root owns those resources and records a terminal run instead of deleting its history.

## Restart and configuration pinning

Scheduled integrations require readiness before admission. Accepted webhooks may instead wait
blocked for setup, with a fixed 168-hour deadline from acceptance that readiness checks never
extend. The database constraint uses elapsed hours, independent of session timezone or daylight-saving
changes. Expiry releases captured inputs without counting as a source failure for continuous-error
disabling. Release rechecks the exact installation/settings and retains the prepared selection for
recovery.

Run status is persisted, workflow execution is durable, and roots and children have deterministic
IDs. Server restart therefore resumes the same run rather than
creating a replacement. Manual source state retains the exact plugin revision selected at
admission. Before source code runs, the sandbox workflow registration also retains the matching
plugin configuration revision. Replay and restart do not resolve current plugin code or
configuration again. Changes after pinning affect later runs, not the retained run.

Manual imports capture `executionSettings.userSettings` at admission after defaults are applied.
Integration runs also capture `executionSettings.integration` with `name`, `providerSpecifics`,
`minimumProgress` and `maximumProgress` when execution is released. The existing
`admitted-source` capture encrypts this state with the `ryot/ingestion/admitted-input` purpose for the
exact ingestion scope. For a blocked integration delivery, release evaluates readiness and captures
the same settings used for that readiness and plan. The prepared release is encrypted with
`PluginConfigEncryptionKey` and bound to the exact ingestion scope; recovery reuses it rather than
selecting settings again.

These settings are execution inputs, not snapshots of user data or authority. Ordinary data reads and
writes, cancellation, deletion and revocation checks, and OAuth connection validity and refresh remain
live during execution.

## Integration finalization

Cancelling an integration import cancels only that run; it does not disable the integration or stop
future scheduled or webhook runs. Continuous-error auto-disable runs only during normal integration
finalization, when the setting is enabled and the five most recent runs are all `failed`.
`cancelled` is not a failure and breaks that sequence.

`import_run.integration_lot` records whether an integration run came from yank or sink admission.
The partial unique index on active yank runs makes concurrent admission choose one winner without a
pre-read. Sink deliveries remain independent runs; one runs at a time per integration, and a released delivery starts only after every earlier-accepted released delivery has started, so deliveries apply in acceptance order.

## Why status transitions, not flags or a registry

A separate cancellation flag would duplicate lifecycle state and still require atomic arbitration
with completion and failure. The `cancelling` status makes that arbitration one conditional update
and prevents normal writes after cancellation wins.

An in-memory registry of workflow handles would be lost on restart. Persisted execution kind plus
deterministic durable IDs lets the replacement backend locate and interrupt the same execution.

## Failure stages

- `input_transformation`: parsing or normalization failed.
- `provider_resolution`: a source reference could not be mapped to a supported provider ID.
- `provider_details`: provider detail lookup or entity population failed.
- `event_policy`: policy evaluation failed before an imported event was written.
- `database_commit`: an entity, event, collection, relationship, or library write failed.
- `source_fetch`: source payload or external source retrieval failed before normalization.

## Plugin checkpoints

Plugin orchestration saves explicit collection, sorting, normalization, and application cursors.
External sorting stays bounded and source captures are immutable. Each checkpoint
advances only after its captures, committed application receipts, and required confirmations are
recorded. A restart loads the saved phase rather than replaying earlier phases. The current unfinished
step retains private call outcomes for interruption and delivery safety. The execution owner keeps
code/configuration pins, artifact retention, and cancellation attached across checkpoints.

### Continuous integration events

A plugin's generic import event intent can declare a sample interval and comparison fingerprint,
or mark an event as a boundary for the same stream. Streams are scoped to the admitted integration,
resolved subject, and event schema. Acceptance time orders source deliveries and decides sampling,
so how long a delivery waits to execute never changes its outcome. A sample accepted before the
stream's next eligibility replaces the pending intent and queues a durable flush at that deadline.
The flush waits while the integration still has a delivery accepted before the deadline pending,
running or cancelling, since that delivery may replace or clear the pending intent. The persisted
event keeps its source occurrence time. The event writer commits its next eligibility, one interval
after the written sample's acceptance or the flushed deadline, with the event, and a successful
boundary clears pending work in that same transaction. Buffered observations settle
their ingestion receipt as unchanged. A later flush uses the captured write authority and normal
event validation and lifecycle dispatch.
