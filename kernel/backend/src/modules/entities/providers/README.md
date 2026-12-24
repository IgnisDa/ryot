# Provider entities

## Operation bindings

Each provider is one manifest script, whose slug is the provider slug and whose `providerOperations`
lists the operations it supports. Its archive holds one compiled module per operation, and ingestion
stores each as its own script, slugged `<provider slug>.<operation>`, whose metadata declares only
that operation. Only the `assets` script keeps `assetInputs`, so queries that filter
scripts by them match one script per provider. Ingestion persists each provider/operation pair in
`definition_provider_operation` for the exact revision, naming that operation's script, and dispatch
calls it with `{ operation, input }`. Provider declarations contain only descriptive metadata.
Active dispatch selects the active revision's pair; admitted population and resolve work select the
retained principal's revision and owner. Neither path falls back to another revision or another
provider when an operation is absent.

## Import admission

`POST /entity-providers/imports` queues an `entity-import` job, and at most one per sandbox slot
runs at a time. A job's priority is how many imports its
user already holds, so a large batch queues behind that user's earlier imports and level with another
user's first. Imports that sandbox scripts or bulk import jobs wait on share these slots at a fixed
lower priority: a bulk import is not waiting on a screen.

- A repeated request for a queued or running import returns the existing job. Once it finishes, the
  same request starts a new job.
- Each user may hold 50 queued or running imports. Further requests get a `429`
  `import-backlog-full` with `retryAfterSeconds`; nothing is queued in memory.
- Admission runs in one short transaction. The job row commits with it, and no transaction spans a
  sandbox or network wait.
- An optional `entryEventSchemaSlug` must name an event schema of the provider's root entity schema,
  otherwise the request fails with `invalid-import-input`. It travels in the job payload, so a
  repeated request joins the existing job with that job's entry event.
- `DELETE /entity-providers/imports/:jobId` stores a cancelled outcome and removes the job. An attempt
  already running carries on until its next write, which finds the job gone and is refused. The
  first stored outcome stands, so that attempt cannot replace the cancellation.
- A finished import stores its entity or failure for seven days. The result endpoint reads the job
  row while it exists, then the stored outcome. Queued and running results wait for a notification or
  up to 20 seconds, then read again.
- A workflow waiting on an import queues the job with `awaitJob` and suspends. The job completes the
  workflow's deferred when it settles, and the workflow then reads the stored outcome.

## Population

Provider details are fetched and validated before database work. Population writes are provider data,
not mutation requests: they plan no before-policies, so the provider's `details` operation shapes them.
Every population write is one `ChangeSets` commit of global entity upserts, global relationship
groups and `population` bookkeeping, with verbatim item identities and queued folds. Its precondition
requires the request attempt to still own its population (`EnrichmentRequests.ownsWrites`), so a
released request writes nothing and fails. `commitPopulation` writes the root, then each child-entity
set (keeping the properties of child relationships that exist), then the base stamp, each in its own
commit, and publishes `populated` before related work. `commitRelatedPopulation` writes related pages,
sweeps and the related stamp, and also requires the entity to still hold the write's related
generation; a superseded generation writes nothing and returns null. Dispatch and live updates follow
each commit.

### Population levels

A population payload carries a required `level`, passed to the `details` operation as `level`.
A `full` run awaits all related groups, pages, and required sweeps before stamping
`entity.related_populated_at` in a final transaction. A `base` run persists the root entity and child-entity sets
only: it ignores any returned `relatedEntityGroups` (no relationship writes, no generation claims,
no sweeps, no related pages) and stamps `populated_at` alone, so existing relationships stay
untouched. Providers should skip related fetches at `base`; a provider that ignores `level` stays
valid. Child-set writes never stamp a child's related level.

### Child related groups

A provider's root population owns its children's canonical data. A child entity has a related level
only when the provider declares the child's schema in its `relatedInputs`, with the
canonical properties that address the child and its related groups. Other children report related
availability `none`. Population admission, enrichment refresh and retry, and the kernel population
reference all accept the provider root or a declared child schema through
`PluginRuntimeResolver.populatesEntitySchema`; imports stay root-only.

A child population requires the stored child and runs no `details` operation. A `base` request does
nothing. A `full` request reads the pinned provider's `relatedInputs`, selects the declared
properties (missing ones fail before any write), claims the related generation, and fetches each
declared group from a `null` continuation. Pages, sweeps, supersession, and the final related stamp
follow the root rules below. Refreshing a root does not refresh its children's related groups.

`ensure` at `base` runs only while `populated_at` is null; `ensure` at `full` also runs while
`related_populated_at` is null, upgrading a base-populated entity. `refresh` always requests `full`.
An `ensure` run preserves an existing root `populated_at` during both the initial upsert and final
stamp. Persistence selects the stored non-null timestamp first in SQL (`coalesce`), even when an
overlapping base run stamped the entity after this run read it. The final stamp fills an unset base
timestamp and stamps the related level with the current command's timestamp. Mutation comparison
uses the preserved base timestamp, so a timestamp-only ensure does not emit an entity change.
Refresh preserves the base timestamp during its initial upsert and writes its new base timestamp
after its child sets succeed. Child sets keep their initial
(non-refresh) semantics during an upgrade.

The `entity-import` job (and so `kernel:entity-import`) requests `base`. After population, the
import commits its `provider-entity-import` completion as a `triggers` change through `ChangeSets`,
planning the completion hooks. After those hooks, an import with an entry event creates that event for the
importing user. A stored marker keeps a retried attempt from creating it again. A failed or refused
event fails the import at the `entry-event` stage; the imported entity stays. `POST /entities/populate` requests `base` for `visible` and `full` for
`foreground` and `assets` interest, and for `assets` also the full image set once population is done (see the [entity interest README](../../../../../client/src/modules/entity-watches/README.md)). The kernel
provider-population reference, through which plugin workflows refresh entities, and explicit enrichment commands request `full`.
That reference admits the request with a durable deferred of the workflow as its waiter (`awaitCompletion`);
the transaction that settles the request, or a request it joined, completes the deferred, whatever the
outcome, and the workflow then reads the outcome. The `entity-import` job waits in its own attempt for the
settlement notification that transaction sends, rereading the request at most a minute apart if a
notification is lost.
Relationship lifecycle hooks of an imported entity (such as plugin association
notifications) therefore run when the entity is first opened in the foreground or refreshed by a
plugin workflow, not at import time.
Populate and explicit request IDs come from `entityPopulationExecutionId`, which hashes the
target, requesting account, level and submission identity into a bounded handle, so a repeated ask
joins the queued request instead of starting another. All callers share population admission; see
[entity enrichment](../enrichment/README.md). Automatic attempt IDs are described below.

### Provider assets

Provider assets are stored by entity and source ID. The population stamp saves the images of the
details result, which lead the set. For a schema whose provider has an `assets` operation the other
held images stay behind them; otherwise the details images replace the set. Nothing fetches the full
set until it is [asked for](../enrichment/README.md#image-sets). Its pages stage in bounded transactions.
With complete coverage the final transaction checks the asset generation, ranks and publishes the staged rows, and removes
the prior published rows. A source-limited result discards staging and keeps the published set. Client reads see only published rows. Search and saved views can access
a compact primary projection on the entity, backed by indexed primary rows. Gallery pages order by
position and source ID. Provider assets follow the entity's read authority and deletion lifecycle.

### Paged related groups

Every related-entity group and related-page result declares `coverage`: `complete`, `more` with a
continuation, or `source-limited` with a reason. A group whose coverage is `more` is written in pages. The
first page is written after the base stamp like any other group, under the entity's current
generation, the population execution ID held in `entity.related_population_generation`. The population job pages each group itself under
the same plugin pin and user scope. Base imports do not start related work and return at the base
boundary. Every group shares the entity's generation, so a newer population supersedes older
paged work for the whole entity.

The job calls the provider's `related` operation once per page, each in its own sandbox execution,
and writes each page in one commit:

- A page upserts only its own entries and deletes nothing. Authoritative groups replace the
  properties of existing relationships; additive groups keep them. A relationship that is otherwise
  unchanged only has its stamp written, directly, with no lifecycle request or change evidence.
- The page index is part of the item and batch identity, so a retried attempt derives the same
  entity IDs. The sweep has its own identity.
- Every page write and the sweep lock the entity row in their precondition and write nothing, with
  an explicit superseded outcome, unless the stored generation is still their own. A newer
  population therefore supersedes an older one without interleaved writes.
- After a page declares complete coverage, an authoritative group is swept: relationships whose other
  end no page of this run kept are deleted through the normal planned-reconciliation delete path
  (triggers, change evidence). Additive groups are never swept.
- A source-limited page writes its entries and ends that group without a sweep. The request can
  succeed, but related availability stays partial or missing until every group has complete coverage.
- A failed page, repeated continuation or the 200-page limit skips the sweep and fails the group. A
  superseded run also skips its sweep and cannot complete the related level. The job collects
  every group's outcome, so one failed group does not prevent successful sibling groups from
  finishing. Enqueue and page failures are not swallowed.
- Each committed related page and sweep publishes `enrichment-updated`, including partial results
  from a population that later fails. The final related stamp checks the generation again under the
  entity row lock before it publishes the related-level update.

A `details` result that declares more coverage for a provider with no `related` operation fails the
population before anything is written.

### Requests and attempts

`EnrichmentRequests` records each population request with the payload every attempt uses, and one
`entity-population` job runs it, eight at a time per process. Each attempt gets its own sandbox
execution and mutation causation identity, `<requestId>-attempt-<number>`. The request is attached
to its root entity as soon as the root upsert commits, including when later stages fail.

The job records `running`, `retrying`, `succeeded`, or `failed` on the request. Only infrastructure
and timeout failures without a sandbox boundary code retry, at most three total attempts, five and
then ten seconds apart. Boundary-code failures, invalid output, unknown script failures, resource
limits, and external-uncertain outcomes do not retry. A successful population that asked for a
translation queues it.

Failures belong to request history, not entity columns. A related-stage failure leaves the committed
base timestamp and successful related pages intact, but does not stamp the related level complete.
The next attempt starts again from provider details under its own execution identity.

### Mutation lock order

Concurrent populations can contain the same related entities and relationships. Every entity
commit transaction, whether global upserts or a change set's entity saves (both persist through
`EntitiesService.writeSaves`), acquires locks in this order before it mutates rows:

1. The schema catalog lock.
2. Domain write authority checks locked by the commit's `WriteTransaction`, once per distinct
   writer, kernel-collection flag, definition owner, and scope.
3. Provider entity identities, sorted by scope, user, entity schema, provider, and external ID
   (`hashtextextended(key, 0)`).
4. User ensure scopes or global provenance scopes (`hashtext(key)`).
5. `entity-mutation:` keys of the known entity ids (`hashtextextended(key, 0)`).
6. Entity rows `FOR UPDATE`, ordered by id.

Population transactions then lock relationship identities, sorted by scope, user, relationship
schema provenance, source entity, and target entity, in one statement of the same shape, and
mutate entity rows before relationship rows.

Steps 3 to 5 are transaction-scoped PostgreSQL advisory locks. Each step is one statement: keys are
deduplicated, sorted in TypeScript by UTF-16 code unit, and locked through
`unnest(...) with ordinality ... order by ordinality`. The lock keys use JSON arrays so field
boundaries are unambiguous. Callers acquire all known locks before the first write; they must not
lock one entity and then discover another mutation target.

The locks are granular. Unrelated entity graphs continue concurrently, while transactions touching
the same provider entity or relationship serialize their conflicting mutations.

Repositories own lock sorting; provider callers submit children and deduplicated related entities in
provider order. Results and sibling lifecycle dispatch follow that order, with entity dispatch before
relationship dispatch. Item command identities do not depend on sibling positions. Child-related stamps stay in the child-set transaction, and nested child sets use the
same provider-order result positions as their input subtrees.

### Deadlock retry

PostgreSQL can still select a transaction as a deadlock victim when a new mutation path violates the
protocol. Population commits and relationship service transactions retry SQLSTATE `40P01` at most
twice after the initial attempt. The retry wraps the complete commit, so rollback finishes before a
fresh transaction starts. SQL errors remain `DbError` values until retry is
complete and are converted to the durable `SandboxRunError` contract only afterward.

Do not retry individual statements and do not move sandbox, workflow, lifecycle, network, or
sleeping work into these transactions.
