# Relationship mutations

Every relationship write commits through [`ChangeSets`](../changes/README.md); `RelationshipsService`
holds only the preparation and persistence engine those commits use. `mutation-primitives.ts` owns
request construction, schema revalidation, locks, source persistence, and change planning. Its
preparation and persistence operations require an active transaction.

A user write has a mode: `upsert` replaces the properties, `merge` overlays the supplied properties
and preserves omitted values (arrays merge without duplicates), `update` requires the relationship to
exist (`relationship-not-found` otherwise), `ensure` writes only when the relationship is absent and
leaves an existing one, including one written since preparation, unchanged, and `delete` removes it
by its endpoints, or by the user's relationship ID once `findUserRelationshipInputs` reads the
endpoints of the IDs the user has.

A relationship schema may declare `userWritePolicy: "source-owner"`. User-scoped creates, updates,
and deletes then require the source entity to belong to the writing user; a visible global target
is allowed. Omitted policy retains annotation-style relationships from visible global sources.
The shared mutation validator enforces the restriction during preparation and commit, using the
stricter of pinned and active declarations. A prepared editor endpoint created in the same commit uses its verified
creation token until persistence can read the stored entity. Authorized global writes remain governed by
their existing plugin and execution authority; this rule neither grants global authority nor runs
a sandbox policy during provider reconciliation.

`prepared-mutations.ts` prepares a commit's user changes as one set (`prepareUserChanges`): schemas in
one read per user, then one short transaction that locks them, reads their endpoints and looks up their
relationships once. A change that would write nothing (an unchanged upsert or merge, an existing
ensure, a missing delete) gets a null request. The owning commit matches every request in one policy
batch chunked by source entity (`matchRelationshipPolicies`), calls the policies outside the
transaction, and applies each decision by item identity (`acceptRelationshipPolicies`); a rejection,
invalid transform or policy failure fails the commit with `PolicyRejected`. `persistPrepared` then
writes the set in the commit transaction with one locked write check per writer, one lock, lookup and
endpoint read, and one statement per operation, failing a write whose relationship changed since
preparation. A null request only rechecks its source. A policy-transformed update writes even when its
final properties match the source.

`planned-reconciliation.ts` reconciles a change set's global relationships in its `ChangeSets` commit transaction. Provider reconciliation is not a policy-subject request, so it plans no before-policies. It seals each group and records replay-stable group results.

Every writing transaction locks in one order: locked domain write checks per distinct writer, scope
and owner (each authority read once per transaction), entity references (`FOR KEY SHARE`, sorted IDs),
relationship identities (one sorted advisory-lock statement), then the schema catalog. Each item then
validates once against its write check's pin. Planned reconciliation takes the catalog lock before the
identity locks. Reads and source writes are one statement per phase. A later item whose identity an
earlier item of the batch wrote fails with `concurrent-relationship-change`, unless it ensures a
relationship that write left. Reconciliation counts population from its prepared requests, and
replayed dispatch references keep their order.

Relationship declarations with `keyed: true` use a bounded `key` unique within the user, source
entity, and qualified schema; every write of one names its key, and a key on another declaration
fails with `invalid-relationship-key`. A change set's relationship upserts and deletes carry the key,
and an upsert whose key exists with another target fails with `concurrent-relationship-change`. An
entity user-data merge moves a keyed relationship's target in place: it checks the target it read
and preserves the row ID. Other declarations use their endpoint pair as identity. Keyed
relationships are user-scoped and carry their key through change sets, imports, RyotQL, and backups.

An upsert's `expected` properties are the relationship as its writer read it: preparation fails with
`concurrent-relationship-change` unless the relationship exists and holds each of those values, and
the commit's conditional write fails the same way if it changed since preparation.

## Projections

A plugin relationship schema may declare `projection: { propertiesSchema }`. The fold of the link's
source entity writes one derived value per user-owned link to `derived_value`. Projection output never
extends or replaces relationship properties, and backups do not export it. Install validation applies
the event-schema rules: a strict, non-empty output schema of at most 20 fields, disjoint from the
relationship properties.

A write to a link of such a schema marks its source entity. RyotQL exposes `relationship.projection`
and `relationship.projectionStatus` with the same rules as events; see
[folds](../derived-values/README.md).
