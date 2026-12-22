---
title: Execution and authority
description: Who a plugin script runs as, what it may do, how folds derive values, how HTTP rate limits work, and how checkpoint workflows run.
sidebar:
  order: 5
---

Every plugin script runs in the sandbox with an authority the kernel decides, never the script.

## Execution authority

Ingestion assigns plugin scope (`system` or `user`); manifests do not.

- The execution subject identifies whose data an invocation uses. It does not widen plugin
  privilege.
- Kernel dispatch selects the subject, never script input.
- Private plugins may initialize their own user entities through `userBootstrap`. They can't write
  global domain data or declare deployment-owned `httpRateLimits` or `oauthProviders`.

### Execution subjects

The subject follows the dispatch path:

| Dispatch                                              | Subject                          |
| ----------------------------------------------------- | -------------------------------- |
| Cron                                                  | System                           |
| User bootstrap                                        | The user being initialized       |
| Operations, imports and user-triggered provider calls | The caller                       |
| Automations                                           | A trusted automation-run subject |
| Durable descendants                                   | Inherited from their parent      |

### Capabilities and hosts

The compiler derives local host capabilities from each entry's reachable code, including helpers,
closures and forwarding methods.

- Executable dependencies do not merge authority: children use their own metadata, and workflow
  replay has no local host capabilities.
- Ordinary scripts receive `ScriptHost`; policies receive `PolicyHost`. Narrowing a helper's host
  type does not grant authority.
- Runtime checks combine pinned metadata, script kind, subject and plugin scope. Domain services
  still enforce ownership.
- Filesystem use derives capability requirements, but trusted paths are supplied separately by the
  kernel.

### Reads and writes

- RyotQL reads current state, not omitted trigger-time evidence.
- Host functions only read. An operation writes by returning a
  [change set](/plugins/reference/data-contracts#change-sets), which the kernel commits atomically
  after the run.
- Relationship changes must choose merge or replace; membership upserts use merge to preserve
  annotations.

See [Script writes](https://github.com/IgnisDa/ryot/blob/main/kernel/backend/src/modules/scripts/README.md#script-writes).

### Host-call budget and cache

- Prefer bounded batch host calls. Do not hide N+1 bridge traffic behind concurrency: each execution
  has a host-call budget and at most four calls may be in flight.
- A provider's operations, and operations in its directory, share one cache namespace by provider
  ID. Other scripts use their own script. Both are isolated by executing user, not plugin owner.

Exact host-function, filesystem and cache limits (key, TTL and restart semantics) are in the
[sandbox runtime reference](https://github.com/IgnisDa/ryot/blob/main/kernel/backend/src/modules/scripts/README.md).

## User bootstrap

A `userBootstrap` entry has a `slug` and `description`, and either names a direct `scriptSlug` or
lists `entities`.

- Each listed entity has a `name`, one of the plugin's own entity schemas and properties valid for
  it. The kernel ensures declared entities itself, one per schema and user, without running a
  script.
- Use an operation only when setup needs logic; it needs no `public`. It receives `{ userId }`, the
  ID of the user being bootstrapped, and returns `{ output, changes? }`.
- A bootstrap operation writes ensures as `changes.entities.ensures`. The kernel commits them once per
  bootstrap execution and script content.

```ts title="manifest/plugin.ts"
userBootstrap: [
  {
    slug: "default-collection",
    description: "Create the user's default list",
    entities: [{ name: "Inbox", entitySchemaSlug: "list", properties: {} }],
  },
],
```

## Memberships

A `memberships` rule links the plugin's member entities to a bootstrap-declared target through one of
its relationship schemas, without a hook.

| Field                     | Meaning                                                                                                                                   |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `slug`                    | Local slug                                                                                                                                |
| `relationshipSchemaSlug`  | The relationship written from member to target                                                                                            |
| `targetEntitySchemaSlug`  | The bootstrap-declared target schema                                                                                                      |
| `memberEntitySchemaSlugs` | At least one member schema                                                                                                                |
| `join`                    | What adds a member (see below)                                                                                                            |
| `silentEventProperty`     | Optional. An event whose property of this name is `true` does not join.                                                                   |
| `recordEventSchemaSlug`   | Optional. An event, belonging to every member schema, written for every new relationship of that schema from a member, whoever creates it |

`join` chooses what adds a member:

| `join` field          | Adds a member when                   |
| --------------------- | ------------------------------------ |
| `entityCreate`        | One of the listed schemas is created |
| `providerImport`      | A provider import completes          |
| `events`              | Any of its events is written         |
| `kernelCollectionAdd` | It is added to a kernel collection   |

The kernel writes the relationship in the same transaction as the source write. Hooks still see those
writes. When the same change set writes that relationship itself, the change set's write stands and
the kernel adds nothing.

## Folds

A fold derives values from its subjects' events after each write that changes them. Define it with
`defineFold` from `@ryot-io/plugin-backend-sdk/folds`; `ryot plugin build` writes one entry of the
manifest's derived `folds` section per subject. Every schema a fold names carries its `owner`: the
plugin itself (`{ kind: "self" }`), the kernel (`{ kind: "kernel" }`), or a declared dependency
(`{ kind: "package", scope, packageId }`). A fold runs for a person only while each dependency it
names is one of their ready plugins and declares the schemas and properties it names. Otherwise the
fold is dormant for them: it folds nothing and its event, relationship and rollup outputs are
deleted. A dependency the person hides or uninstalls leaves the fold dormant until it is back, when
every subject replays. A dependency update that removes a schema or property the fold names is never
refused; the plugin then shows that it needs an update.

- `subjects` lists each entity schema the fold folds, at most once per plugin, with its `owner`,
  `entitySchemaSlug` and `entityProperties`. Several plugins can fold one entity, each keeping its own
  state. `entityProperties` lists every entity property the fold reads for it, as
  `{ owner, entitySchemaSlug, properties }`: of its subjects, and of the entities and sessions its
  events are on. A change to one replays the subjects that read it; other content changes fold
  nothing.
- `events` lists the event schemas routed to the fold, as `{ owner, eventSchemaSlug }`. An event of a
  listed schema belongs to its session when the plugin's fold of the session's schema folds it, and
  otherwise to its own entity.
- `rollups` optionally declares the rollup rows its results carry.
- Set `projection: { propertiesSchema }` on an event or relationship schema to receive a value per
  record.
- A fold of another owner's subjects, the kernel's or a dependency's, returns only its `value`,
  `refresh` and `rollups`: its `events`, `relationships` and `changes` stay empty, since that owner's
  records and their projections stay its own. A result that writes them fails the run.

### Fold contract

A fold is read-only. One run folds up to `FOLD_LIMITS.runSubjects` subjects. It receives
`{ subjects }`, each `{ subjectEntityId, value, absorbed, changes }`, and returns exactly one result
per subject.

```ts title="backend/exercise-records.sandbox.ts"
import { defineFold } from "@ryot-io/plugin-backend-sdk/folds";

export default defineFold({
  name: "Fold exercise records",
  slug: "fold.exercise-records",
  events: [{ owner: { kind: "self" }, eventSchemaSlug: "workout-set" }],
  subjects: [
    {
      owner: { kind: "self" },
      entitySchemaSlug: "exercise",
      entityProperties: [
        { owner: { kind: "self" }, entitySchemaSlug: "workout", properties: ["startedAt"] },
      ],
    },
  ],
  value: ExerciseRecordsValue,
  load: ({ replaying }, host) => readSets(replaying, host),
  replay: ({ subjectEntityId }, host, sets) => replay(sets.get(subjectEntityId) ?? []),
  update: ({ value, changes, subjectEntityId }, host) =>
    update(value, changes, subjectEntityId, host),
});
```

`defineFold` decodes each
stored and absorbed value with `value`, failing the run on one that does not decode. It calls `load`
once per run with `{ subjectEntityIds, replaying }`, where `replaying` holds the decoded subjects that
replay, and passes its result to every handler. It calls `replay` when there is no value or `changes`
is `null`, and `update` otherwise. `absorbed` holds the
values of subjects merged or restored into this one, with `ids` mapping their old entity and event
IDs to new ones.

| `changes`  | Meaning                                                                                                                                                                                                                                                                                                                |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `null`     | A full replay. Read the subject's history and return every projected event and link output; the kernel replaces all of the subject's outputs. New subjects, rebuilds, merges and declared property changes replay.                                                                                                     |
| A list     | `{ before, after }` per changed event, `null` outside the subject. Return only outputs that changed, reading only the history the change can affect; the kernel deletes the projections of events without an `after` and keeps the rest, while rollup rows change only by the keys returned (see [Rollups](#rollups)). |
| Empty list | Only links, a fold request or a refresh changed                                                                                                                                                                                                                                                                        |

`foldChangeImages` splits a change list into retracted and added images.

### Incremental correctness

- Incremental results must equal a full replay of the same history, so keep in `value` what an
  update needs to resume.
- Read history with `foldSubjectEventPredicate(event, { subjects, events, folds })` and
  `foldEventImageSelection(event, entity)` from `@ryot-io/plugin-kit/ryotql`. `events` names the
  event schemas to read and `folds` the plugin's folds, each in the form of the manifest's `folds[]`
  (`{ subject: { owner, entitySchemaSlug }, events: [{ owner, eventSchemaSlug }] }`), so a fold over
  kernel or dependency events reads them the same way. They route and shape events as the kernel does
  (ISO UTC timestamps). Use them in a static recipe with the subject list
  and bounds as parameters. A read over several subjects also selects
  `foldEventSubjectSelection(event, folds)`, and `foldSubjectRows(subjectEntityIds, rows)` from
  the same module groups its rows under each subject they belong to.
- Do not page one query over every subject: each page would scan every subject's events again. Count
  each replaying subject's events in one query, then pass the counts to `readFoldSubjects` from
  `@ryot-io/plugin-backend-sdk/folds`. It reads together the subjects whose rows share a page, and
  alone each with more than a page.

### Time-dependent results

A result whose outputs depend on the current time sets `refresh`: `{ date }` (`YYYY-MM-DD`, from the
start of that day in the user's reporting time zone) or `{ instant }`. When it passes, the kernel
folds the subject again with an empty change list.

### Rollups

A fold can store rows for aggregation alongside its projected events, so reports sum stored rows
instead of reading every event's history. Declare each rollup in the fold's `rollups`:

```ts
import type { PluginFoldRollup } from "@ryot-io/plugin-kit/schema";

const activity = {
  slug: "activity",
  dimensions: [
    { name: "kind", type: "string" },
    { name: "entityId", type: "entity" },
  ],
  measures: [
    { name: "minutes", type: "number" },
    { name: "sessions", type: "count" },
  ],
} as const satisfies PluginFoldRollup;
```

- A fold declares at most `FOLD_LIMITS.rollups` rollups, each with at most
  `FOLD_LIMITS.rollupDimensions` dimensions and 1 to `FOLD_LIMITS.rollupMeasures` measures. Names are
  camelCase, distinct within the rollup, and not `at`, `day`, `rollup`, `rowKey`, `pluginId` or
  `subjectEntityId`.
- The order of `dimensions` and `measures` fixes where each value is stored; changing a declaration
  rebuilds the plugin's folds. Every fold of the plugin that declares a slug must declare it
  identically, with the same script.
- A result's `rollups` maps row keys the fold chooses, such as event IDs, of 1 to
  `FOLD_LIMITS.rollupKeyLength` UTF-16 code units, to at most one row per rollup, built with
  `foldRollupRow(declaration, { bucket, dimensions, measures })` from
  `@ryot-io/plugin-backend-sdk/folds`. Every declared name is required; dimensions are text of at
  most `FOLD_LIMITS.rollupDimensionLength` UTF-16 code units or `null`, `number` measures are finite
  or `null`, and `count` measures are non-negative integers.
- `bucket` places the row on a reporting day: `{ date }` counts on that date, `{ instant }` on its day
  in the user's reporting time zone (recomputed when the zone changes), and `null` only in reports
  without a start or end.
- A replay replaces the subject's rows with those it returns. An update replaces the rows of each row
  key it returns and keeps the others, so a key returned with a rollup missing drops that row, and a
  key returned as `{}` drops all of its rows: return that for the key of an event that left the
  subject.

Read them with `rollupSource(declaration, alias, reference)` from `@ryot-io/plugin-kit/ryotql`. Its
`table` is the `rollup` table, `where` selects the declaration's rows, `dimension(name)` and
`measure(name)` are the stored values, `day` is the reporting day at UTC midnight (null when
undated) and `at` the instant (null unless timed). `entity(name, alias)` left-joins the entity an
`entity` dimension names. A grouped aggregate joins it only for the groups of the page it returns,
instead of for every row, when it reads the entity's fields only in groups, its `orderBy` reads none
of those groups, those groups come after every other group not in `orderBy`, and another group
remains, such as the dimension itself. Otherwise it joins every row.

A grouped aggregate pages with a `limit` only when a cursor can resume it: every group is a scalar
value, or is read through an entity joined only for the page's groups as above. Otherwise leave the
limit off; it then returns every group at once and fails above 1,000 groups.

```ts
const rows = rollupSource(activity, "activity", reference);
const titles = rows.entity("entityId", "title");
const topTitles = aggregate(rows.table, {
  limit: 10,
  joins: [titles.join],
  where: and(rows.where, gte(rows.day, periodStart), lt(rows.day, periodEnd)),
  measures: [measure("minutes", { function: "sum", expr: rows.measure("minutes") })],
  groupBy: [
    field("entityId", rows.dimension("entityId")),
    field("name", column(titles.table, "name")),
  ],
  orderBy: [measureDescending("minutes"), groupAscending("entityId")],
});
```

`day` holds the reporting day in the owner's current reporting time zone, so compare it with dates of
that zone.

### Fold changes and timing

- A result's `changes` are applied before the fold runs once more for the subjects they changed;
  asking again fails the subject.
- Fold-owned events skip before-policies and after-hooks.
- A fold of the plugin's own subjects runs right after an interactive write, outside its
  transaction, or later as a job; a fold of another owner's subjects runs only as a job. Either must
  give the same result however late it runs.
- A failing fold never undoes the write; its subject reads as pending or failed until a fold
  succeeds.
- Changing the fold script, a folded event schema or a rollup declaration replays every subject. So
  does a dependency's update that changes an event schema the fold folds or an entity property it
  reads; a dependency update that changes neither replays nothing.

See [folds](https://github.com/IgnisDa/ryot/blob/main/kernel/backend/src/modules/derived-values/README.md)
for the kernel side.

## HTTP retries

Each `host.httpCall` attempt times out after 8 seconds. The kernel retries an attempt up to three
times when it times out, can't connect, or receives HTTP 502, 503 or 504, waiting 1, 2 and then 4
seconds, or the response's `Retry-After` when it is shorter than 30 seconds.

- Only requests that are safe to repeat retry: `GET`, `HEAD`, `OPTIONS`, `PUT` and `DELETE` by
  default.
- Pass `idempotent: true` for a read-only `POST`, such as a GraphQL query, or `idempotent: false`
  for a `GET` with side effects.
- Retries happen inside one host call, so they do not count toward the execution's `httpCall`
  limit. Scripts should not add their own retry loops.
- `httpCallJson(host, label, method, url, options?)` from `@ryot-io/plugin-backend-sdk/http` calls a
  JSON endpoint and decodes its body; `decodeHttpJson(body, label)` decodes a response the script
  checked first. An invalid body fails with `HttpJsonError`, naming `label`.

## GraphQL services

`@ryot-io/plugin-backend-sdk/graphql` derives each query from its result schema:

```ts title="backend/lib/vendors/example.ts"
import {
  defineGraphqlQuery,
  graphqlField,
  graphqlVariable,
} from "@ryot-io/plugin-backend-sdk/graphql";
import { Schema } from "@ryot-io/plugin-kit/effect";

export const bookQuery = defineGraphqlQuery({
  name: "ExampleBook",
  variables: { id: graphqlVariable("Int!", Schema.Int) },
  result: (variable) =>
    Schema.Struct({
      book: graphqlField(
        Schema.NullOr(Schema.Struct({ id: Schema.Int, title: Schema.NullOr(Schema.String) })),
        { arguments: { id: variable("id") } },
      ),
    }),
});
```

- `graphqlRequest(host, endpoint, query, variables)` sends the query and decodes `data`. GraphQL
  errors and failed statuses fail with `GraphqlError`; unusable responses fail with
  `GraphqlResponseError`. It requires the `httpCall` capability.
- `graphqlField(schema, { scalar: true })` decodes a JSON scalar instead of selecting subfields;
  `graphqlEnum(value)` passes an enum argument.
- In tests, `validateGraphqlQueries(sdl, queries)` from `@ryot-io/plugin-backend-sdk/graphql-schema`
  checks queries against a schema snapshot, including that result schemas accept every null the
  service may answer. `printGraphqlQuerySchema` produces that snapshot from an introspection response.

## HTTP rate limits

Every manifest includes `httpRateLimits`, using `[]` when empty.

| Field        | Rule                                                                                     |
| ------------ | ---------------------------------------------------------------------------------------- |
| `key`        | Lowercase slug                                                                           |
| `requests`   | Positive safe integer                                                                    |
| `intervalMs` | Positive safe integer                                                                    |
| `origins`    | Non-empty list of HTTP(S) origins with no path, query, fragment, credentials or wildcard |

```ts title="manifest/plugin.ts"
httpRateLimits: [
  { key: "example-api", requests: 4, intervalMs: 1000, origins: ["https://api.example.com"] },
],
```

- Origins are normalized before the unique key and origin checks.
- Limits are deployment-global, not per plugin, script, user or credential.
- Identical declarations can coexist. Conflicting declarations sharing a key or origin reject the
  prospective active snapshot.
- Matched traffic uses an evenly spaced global schedule with no burst reservation.
- A generic HTTP 429 retries after a valid `Retry-After`, otherwise after the declaration interval.
- In workflows and in provider operations other than `search`, `search-options` and `assets`, a call
  waits as long as it must. In every other script, including operations and hooks, it waits at most 10
  seconds and then fails. [Retries](#http-retries) in those scripts must also finish within the 10
  seconds.
- Requests a person is waiting for go ahead of background ones.
- Unmatched origins are not constrained by this limiter.
- Every origin must also be listed in [`httpOrigins`](/plugins/reference/manifest#network-access).
- Private plugins can't declare `httpRateLimits`.

## Checkpoint workflows

Workflow modules call declared activities and child workflows within a bounded step, then save the
next checkpoint or return their final output.

Long-running workflows declare a `checkpoint` schema. The kernel calls
`run(input, step, checkpoint, execution)` with `null` on the first step and the last saved value on
later steps.

- Return `{ output, changes? }` to finish, or `yield* step.save(nextState, changes?)` to commit the
  next checkpoint and end this step.
- A step's `changes` commit once at its boundary, before its checkpoint or output is recorded.
- Keep each step bounded. Use cursors and artifact references rather than accumulating source
  records.
- A saved checkpoint survives process restarts without rerunning completed steps.
- Code, configuration, input and start time stay pinned for the whole execution.
- A bounded workflow that finishes in one step can omit `checkpoint`.

```ts title="backend/workflows/import.sandbox.ts"
export default defineWorkflow({
  slug: "import",
  name: "Import",
  input: importInput,
  output: importSummary,
  checkpoint: Schema.Struct({ nextPage: Schema.Int }),
  run: (input, step, checkpoint) =>
    Effect.gen(function* () {
      const nextPage = checkpoint?.nextPage ?? 0;
      const batch = yield* step.activity("read-page", readPage, { ...input, page: nextPage });
      yield* step.child("apply-page", applyPage, batch);
      if (batch.done) return { output: yield* step.child("summary", summary, input) };
      return yield* step.save({ nextPage: nextPage + 1 });
    }),
});
```

### Activities and child workflows

`step.activity` calls an operation and `step.child` a workflow, through declared references. Their
call names are local to the current checkpoint.

- An activity is an operation, usually without `public`. Its `run` returns `{ output, changes? }`:
  `output` is what the reference's `output` schema describes, and the kernel commits `changes` once
  when the activity completes and hands the workflow only `output`.
- The backend compiler and manifest validation reject a `step.activity` target that is not an
  operation.

### Determinism

- The kernel keeps call outcomes only for an unfinished step, so it can complete interrupted calls
  without guessing whether an external write succeeded.
- Keep call order, names and inputs deterministic within an unfinished step.
- Move ambient time, randomness, network, filesystem and ordinary host functions into activity
  operations.
- Use `Effect.fail` for expected failures.
- There is no public replay journal or durable sleep API.

Runtime pinning, checkpoint persistence and private call recovery are described in the
[sandbox runtime reference](https://github.com/IgnisDa/ryot/blob/main/kernel/backend/src/modules/scripts/README.md).

### Executable references

Create executable references with `defineOperationReference` and `defineWorkflowReference` from
`@ryot-io/plugin-backend-sdk/workflow`.

- `defineExecutableAlternatives({ id, stage, references })` and `selectExecutable(alternatives, key)`
  constrain selection to registered targets.
- Use `stage: "settings"` for setup choices and `stage: "record"` for choices refined from collected
  records.
- Configuration and executable SDK methods must be called directly; method aliases are unsupported.
