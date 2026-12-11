# Change sets

Every write commits through `ChangeSets.commit(changes, command, options)`. `Changes` (`changes.ts`)
takes the part names and shapes of the wire `ChangeSet` (`@ryot-io/contract/modules/changes/change-set`)
and adds kernel-only parts and fields, so a decoded change set already is one. Parts name schemas by
slug; `options.writer` decides who acts, whose they are and in which scope they write:

- a kernel writer (`{ kind: "kernel", actorUserId, scopeUserId, owner? }`, built by
  `kernelWriter(userId, owner?)`) acts for `actorUserId`, writes in `scopeUserId`'s scope, or the
  global scope for `null`, and names `owner`'s schemas, the kernel's without one;
- a script writer (`{ kind: "script", principal }`) writes as its principal: its plugin revision's
  schemas and its provider, acting for its execution user in that user's scope. Its changes must
  decode as a `ChangeSet`; a kernel-only part or field fails the commit with `ChangeSetRejected`.

The actor and the scope's user must be the same, so the actor of a global write is null: a kernel
writer naming different users fails with `ChangeSetRejected` (`writer`), and `DomainWriteChecks`
refuses a script write whose stored owner or scope is not the principal's execution user. The actor
owns the commit's idempotency key, plugin settings and signal principal; everything else is written
in the scope. Keeping the two apart lets co-editing (writing in a scope another user shared) relax
those checks and change `kernelWriter` instead of reshaping the writer.

## Parts

- `entity`: a user-owned root entity create or update; an update carries its expected baseline.
- `entities`:
  - `creates` (kernel writers only) may carry an `externalId`, `provider` and `populatedAt`, a `key`
    other parts name it by, and a `match` (an entity ID in scope, or a normalized name with
    properties, `prefer` first) whose entity is kept instead of created; a `required` match that finds
    none fails the change set. With a provider, an existing entity is updated when `updateExisting` or
    while it is an unpopulated stub, and kept otherwise.
  - `references` (kernel writers only) name an existing entity by key without writing it.
  - `deletes` skip entities that no longer exist; `preserveHistory` refuses an entity with events
    instead of cascading.
  - `clears` and `merges` of user data go through `EntityUserDataService`; a kernel writer's `null`
    schema accepts the entity's own.
  - `updates` of existing entities, checked like a root update, at most once per entity, and bootstrap
    `ensures`.
- `relationships`: user `upserts` (`merge` or `replace` properties) between the root, existing or
  keyed entities, and `deletes` naming a relationship by `relationshipId` or by its endpoints, schema
  and `key`; a keyed schema names the relationship's `key`. Kernel writers may also send `updates`,
  `ensures`, and `events` a change records from what it wrote. See
  [relationships](../relationships/README.md).
- `events`: tagged `create`, `update` and `delete` items, with optional `expected` session event IDs
  and scope `baselines`. `eventMutation` translates each item, for change sets and fold outputs alike.
- `settings`: a patch of the writing plugin's user settings.
- `signals`: emissions planned through `SignalEmissionService.planSignal`, under the writer's schemas,
  its user (or the system principal) and `signal:<discriminator>`.
- `notifications`: messages for the run's account; admission queues delivery.
- `globalEntities` and `globalRelationships`: provider-owned upserts in the user's scope, or the global
  scope for `userId: null`. A kernel writer's upserts name their `provider`; a script's take its
  provider and never update existing entities.
  Endpoints and selector anchors name existing or upserted entities by schema, external ID and
  provider. Kernel writers may page a group (`paging: { kind: "page" }`), sweep it
  (`{ kind: "sweep", kept }`) or `preserveExisting`.
- `triggers` and `population` (kernel writers only): changes recorded for a scope's hooks, and
  related-population claims and stamps.
- `retirements` (kernel writers naming a plugin `owner` only): the slug-level `SchemaDataImpact`s
  `diffSchemaEvolution` classifies, with the `manifest` that activates them in place of `base`. Each
  is applied set-based to every user's rows of the owner's schema, through the owning service: a
  removed entity schema deletes its entities (the events on them or in their sessions, their
  relationships and collection memberships go by cascade, and references to those events are
  released), a removed event, relationship or signal schema deletes its events (matched by slug and
  parent entity schema), relationships or subscriptions, a removed property is stripped, values the
  manifest's property no longer accepts are removed, required defaults are backfilled after that, and
  stored user settings of every installation, uninstalled ones included, whose definition changed
  since `base` and whose value the manifest no longer accepts are dropped. Rewritten events advance their
  revision and scopes. Retirements run no policies and record no triggers, and the result's
  `retired` lists each impact's affected row count. They take no locks of their own, so the writer
  holds the owner's ingestion lock exclusively through its precondition's `lock`.
- `folds`: requests to fold entities again with no change, for the writer's user or, with
  `scope: "all-users"`, every user with events on them.

A part `CollectionsService` builds carries `kernelCollection`, so a plugin writer commits it under the
kernel collection and `member-of` schemas. Entity parts write in the writer's scope; a kernel writer
with `userId: null` may send global entity `creates`, `updates` and `deletes`, and every part that
needs a user fails such a commit with `ChangeSetRejected`. The entity and relationship HTTP routes
refuse kernel-owned schemas with `kernel-owned-schema` before committing.

`CHANGE_SET_LIMITS` holds every per-part bound. Each part has one descriptor in `changesParts`
(`changes.ts`): its script writers, whether it needs a user or only a script principal resolves it,
its schemas and its references. Authority, declared-schema, reference, writer and empty-change-set
checks derive from them.

## Authority

Script authority applies only to script writers. `authorizeChangeSet` resolves what the principal may
write once, before preparation, and `undeclaredSchema` rejects a schema the pinned revision does not
declare. A violation fails with `ChangeSetRejected`, naming the part:

| Part                                                                 | Writer                                                                             |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `events`, `relationships`, `folds` (user)                            | Pinned plugin with an execution user                                               |
| `entity`, `entities.deletes`/`clears`/`merges`/`updates`, `settings` | Pinned plugin, direct user execution                                               |
| `entities.ensures`                                                   | Also the plugin's user bootstrap script                                            |
| `settings`                                                           | Not integration, import, initialization or bootstrap executions                    |
| `signals`                                                            | Automation runs and system executions of a pinned system plugin                    |
| `notifications`                                                      | User automation runs; plugin messages are stamped with the plugin namespace        |
| `globalEntities`, `globalRelationships`                              | System executions of a pinned system plugin; entity upserts also need its provider |
| `folds` (all users)                                                  | Pinned plugin; a system execution needs a system plugin                            |

Every existing entity and event a script names (`changeSetReferences`) must belong to the writing
plugin, and a user entity or event to the execution user. A reference owned by another plugin or the
kernel, or an entity named under another schema, fails with `ChangeSetRejected`; in a clear or merge it
fails as `entity-schema-mismatch`. Another user's entity or event fails as not found. Agent and
projection executions and before-stage runs write nothing.

Kernel writers skip script authority and rely on the services' own checks (`DomainWriteChecks`,
`EntityUserDataService`, `PluginUserSettingsWriter`). Scripts reach `ChangeSets` only through
`ScriptChanges`. Parts only a script principal resolves (`settings`, `folds`, event `expected` and
`baselines`, `notifications`) fail a kernel commit.

## Preparation and commit

Preparation holds no transaction over sandbox execution. It prepares the entity saves (root, creates,
references, updates) through `EntitiesService.prepareSave`, relationships, ensures, entity deletes
(per schema), and clears and merges, whose planned event changes join the change set's: a delete
cascades to every event referencing its entities, a clear deletes the captured events, and a merge
moves them. A create's `match` is decided then; when a matching entity appears before the commit, the
change set is prepared and committed once more, so concurrent creates of one name share the first
entity.

Event changes are then prepared in one events transaction, which also matches every policy batch.
`matchPolicies` chunks batches into at most 50 items whose requests fit half the sandbox context limit,
keeping a subject's items together, so a once-per-subject policy runs once per subject. When no policy
matches, the commit continues in that transaction. Otherwise `applyPolicies` calls each matched policy
once per chunk outside any transaction, holding the request in memory, and a second transaction
commits. Entity policies run before event policies, which see entities as entity policies left them. A
relationship or entity rejection or invalid transform fails the change set with `PolicyRejected`.

The commit transaction runs, in order: the precondition's `lock`, the catalog lock, the receipt's
`load`, the precondition's `check`, the settings patch, source writes (event group capture; each clear
and merge's admission, locks and recheck; entity saves as one set; relationships and the events they
record; events; baselines), ensures, entity deletes, retirements, the rest of each clear and merge, global upserts
and reconciliation, population, triggers, signals, notifications, fold requests, the precondition's
`written`, and the receipt's `record`. A failure anywhere rolls everything back; lifecycle dispatch
starts after commit, and durable callers run the commit inside one activity. Entity, relationship,
event and event-reference rows are inserted through their repositories' `insertMany`, the same
inserts [backup restore](../backups/README.md#export-and-restore) uses; the owning services'
write steps (`EntitiesService.writeSaves`, `writeEnsures`, `writeDeletes` and the relationship and
event persistence steps) are called only from this pipeline.

Each attempt has one `WritePreparation` and each transaction one `WriteTransaction`, handed to every
step; features keep per-scope state through `writeState`. Every commit stores its fold change lists and
queues fold jobs. An interactive commit then folds outside any transaction before returning, so a save
normally includes its derived state; a background commit, or one passing `queueFolds`, leaves them to
their jobs (see [folds](../derived-values/README.md#when-a-fold-runs)). A failing fold never rolls back
the commit.

### Validation

`ChangeSets.validate(changes, command, principal)` checks a script's changes as its commit would,
without writing them: it resolves the script writer and its authority, checks the global upserts,
prepares the changes, matches policies in a transaction after the catalog lock, and calls every
matched policy, through the same steps `commit` uses. As in a commit, only the policies of the
user's effective plugin revisions match, and an item a policy refused fails with `PolicyRejected`
as its write would. It records no receipt, runs no precondition,
writes no row, and records no trigger or fold request. The write checks preparation takes under lock
run as in a commit; checks that only the commit transaction makes (settings patches and event group
constraints) do not. A dry run's principal only validates: `commit` rejects it as its writer.

It answers a `ChangeSetSummary` (`@ryot-io/contract/modules/changes/change-set`): how many items
each part writes, grouped by the schema they name, as the writing revision's `ManifestText`, or the
part and message of a `ChangeSetRejected`. Event changes are counted by the schemas preparation
resolved, so updates and deletes named by ID still carry their schema; relationship deletes named by
ID and parts without a schema carry no name. Every other failure fails as `commit` would.
`ScriptChanges.validate` validates a script's returned changes under its command and maps those
failures to `ScriptChangesRejected` as its commits do.

### Preconditions

`CommitOptions.precondition` holds `check`, `written` and an optional `lock`, for writers whose
durable state decides whether to write:

- `lock` runs first in each transaction that runs `check`, before the catalog lock.
- `check` runs before preparation in a durable commit, in the events transaction after the catalog lock,
  and again in the commit transaction when policies ran. False records an empty result; any failure
  other than `DbError` refuses the commit with that error.
- `written` runs after every other write when the commit wrote anything, so a writer records its own
  ledger in the same transaction.

| Writer                   | `check`                                                                          | `written`                                                           |
| ------------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Provider population      | The request attempt owns its population; a related write's generation is current | The root base check                                                 |
| Signal schedule delivery | Account admission, then the occurrence is undelivered under its lock             | The `signal_schedule_delivery` row                                  |
| Reminder due             | The reminder is still due under its lock                                         | Its trigger, formatter run and dispatch, or its disabled settlement |
| Plugin activation        | The reviewed activation is current and its recounted data impact is approved     | Activating the plugin's revision                                    |

### Independent event creates

`CommitOptions.independentEvents` gives each event create its own outcome; every other part stays
all-or-nothing. `outcomes` lists every create by position, and `toCreateEventsResponse` builds the HTTP
response from them:

- a preparation failure fails only its item, including a forbidden managed asset;
- a policy rejection is `skipped_by_policy`, and a policy item error fails the item;
- a policy that cannot run writes nothing and fails every unsettled item with `policy-execution-failed`;
- a commit conflict writes nothing and fails every unsettled item with `mutation-conflict`, or
  `asset-forbidden` when an asset changed after preparation.

`idempotency: { key, kind }` commits once per key in the account's idempotency key and answers the
recorded `CreateEventsResponse`: the integration sample and coalesced import event under the sample's
operation identity (verbatim identities), and the provider entry event under its import job's ID.

The result also lists `cleared` and `merged` responses, user relationship changes (`relationships`),
saved entities (`entities`), planned `signals` and `deleted` entity IDs, each under its item identity.
`verbatimIdentities` (`events`, `relationships`, `entities`) keeps the caller's item identities as
write identities, so imports and collections keep their keys. The entity editor commits with its
idempotency key as the `receipt`. Generic and data imports pass `importItem`: the result is held in the
account's idempotency key under the command's item identity, the import's `lock` runs first in each
transaction, and `recorded` runs with the result it records (see [imports](../imports/README.md)).

## Script changes

`ScriptChanges` (`#modules/scripts/executions/script-changes`, implemented by `ScriptChangesLayer`)
commits a script's returned changes. `scriptChangesCommand` builds the command: an automation run's
changes descend from its trigger, keeping its root budget; any other script starts a root causation.
Every ID the commit derives comes from the caller's `executionId`.

Failures become `ScriptChangesRejected`, and `scriptChangesFailure` reports them:

| Reason               | Source                                                                    | Reported as                                   |
| -------------------- | ------------------------------------------------------------------------- | --------------------------------------------- |
| `conflict`           | `CommitConflict`                                                          | `resource-unavailable` with its conflict code |
| `policy-unavailable` | `PolicyUnavailable` (`resource-unavailable`, `timeout`, `infrastructure`) | `resource-unavailable`, retried               |
| `policy-rejected`    | `PolicyRejected`                                                          | `script-failure` with its reason              |
| `refused`            | user-data refusals the user's choice of entities causes                   | `script-failure` with a kernel message        |
| `invalid`            | anything else                                                             | `invalid-output`                              |

A commit with a `receipt` commits exactly once against that `CommitReceipt`
([mutation admission](../mutations/README.md#idempotency-keys)). `load` runs before preparation (or
`peek`, without a transaction) and first in the commit transaction, where a stored result ends the
commit; `record` runs after every write.

| Caller                        | Receipt                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------- |
| Operations                    | The operation's idempotency key, when the caller passed one                  |
| After hooks                   | The `script_run` row: `load` locks it, `record` finalizes it as succeeded    |
| Workflow steps and activities | `commitKeyed` under the step's or activity's execution ID                    |
| User bootstrap scripts        | `commitKeyed` under the bootstrap execution ID and the script's content hash |

A system execution has no account, so it has no receipt and may write only parts whose deterministic
IDs make a repeat a no-op: global upserts, signals and all-user fold requests.

## Locks and identities

A settings patch is applied first through `PluginUserSettingsWriter`; its transaction takes the user's
ingestion fence and user-write lock before the catalog lock. Entity reference locks are held to the
end, so change sets writing events under one entity serialize on its row.

Each commit transaction takes the user's catalog lock (`LifecyclePlanner.lockCatalog`): the ingestion
fence, every installed plugin's shared configuration lock, and shared locks on those plugin and
installation rows. The user's plugins are then read once per transaction, and every definition read,
policy match and write check uses that reading. `DomainWriteChecks` caches locked authority per
transaction: pins per principal, installations per plugin and user, accounts per user. Preparation
takes no authority locks; it reads each writer's pin once, and the commit reuses it while the writer
is still executable on the same active revision and configuration revision.

Every item's identity is `<change set itemIdentity>:<item itemIdentity>`. Event changes require an
`itemIdentity`; the entity, relationships, creates and updates default to their part and position
(`entity`, `relationship:<index>`, `entity-create:<index>`, `entity-update:<entityId>`, and so on).
Repeated event identities or event IDs are rejected. Declared event-group constraints are checked once,
after every event chunk in the transaction.

## Baselines and conflicts

Operations accept an `idempotencyKey`; a retry with the same key and input returns the original
result, and different input conflicts. Without a key, a retried change set derives the same IDs.

Entity updates carry an expected name, properties and `updatedAt`. Event updates and deletes may carry
expected references, occurrence time, property values and absent property names, and a change set may
carry the expected session event IDs. A kernel commit whose event went stale outside its `expected`
fields is retried at most twice while the snapshot still matches; script commits are not retried.

`commit` fails with `CommitConflict` (`conflict.ts`) when a baseline changed or
vanished, or the user data a clear or merge acts on no longer allows it. Its `CommitConflictCode` is
`event-stale`, `entity-stale`, `event-not-found`, `entity-not-found`, `mutation-conflict`,
`concurrent-relationship-change`, `state-conflict` or `child-mapping-conflict`, with the IDs involved.
Each route maps it to its own wire error; plugin operations map it, and the SDK's
`StaleBaselineError`, to HTTP 409 `changes-conflict`.

Event `baselines` name a visible entity of the plugin and the revision of the user's plugin event
scope, which every insert, edit, delete and reference move advances. Readers take the revision from
RyotQL's `eventScope` table (zero without a row); the commit compares it under the entity locks.

An event create may name an `orderAfter` anchor and suffix: an existing event in the same user's plugin
scope sharing an entity or session. Commit rechecks the anchor under an event lock; an update can
replace it or clear it. Ordering never rewrites audit timestamps.
