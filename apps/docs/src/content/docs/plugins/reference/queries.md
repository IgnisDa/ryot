---
title: Queries and recipes
description: Declared queries, RyotQL recipe helpers, operation recipes and entity presentation sources.
sidebar:
  order: 4
---

Plugins read data with RyotQL documents built from shared recipes. For the query language itself,
see the
[RyotQL API](https://github.com/IgnisDa/ryot/blob/main/packages/ryotql/README.md).

## Declared queries

Optional `queries` maps names to `{ kind: "document", title, description, document, entitlement? }`.

| Field         | Meaning                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------- |
| `kind`        | `"document"`: Ryot runs the query's document                                                            |
| `title`       | A short capitalized phrase, such as "Read journal", that assistants and approval screens show to people |
| `description` | What the query reads and how to call it                                                                 |
| `document`    | A static `PluginRyotQLDocument` built from shared recipes                                               |
| `entitlement` | Optional entitlement required to run it                                                                 |

```ts title="manifest/queries.ts"
const reference = { kind: "self" } as const;

export const declaredQueries = {
  "workout-detail": {
    kind: "document",
    title: "Read workout",
    document: workoutDetailRecipe({ reference }).document,
    description:
      "Read one workout by entityId, including its recorded start and end times, notes, energy, and linked workout template.",
  },
};
```

- Build each static authored document from shared recipes. Declare runtime inputs as parameters and
  send paging through request `pages`.
- Ingestion validates all authored branches and control targets against effective definitions.
- Runtime execution reads the persisted revision's query section and resolves parameter values and
  source authority on the server.
- User calls identify the scoped package and declaration name. Pinned system scripts resolve their
  own declarations at their retained revision.
- Every `package` reference in a document must name a declared
  [dependency](/plugins/reference/package-layout#dependencies).
- Parameter labels follow the [RyotQL parameter label](/plugins/reference/data-contracts#ryotql-parameter-labels)
  rules.

### Computed queries

A query that a document can't express, such as one that combines several reads or aggregates in
code, is a computed query. Declare it with
[`defineQuery`](/plugins/authoring/backend#computed-queries) in the backend: `ryot plugin build`
adds it to `queries` as a `kind: "script"` entry under its slug, with its parameters and the JSON
schema of each named query's rows. Don't author that entry yourself.

- Its contract comes from `defineQueryContract({ parameters, result })` in `shared/`, so screens
  and the script share it. `result` maps each query name to the Effect Schema of one row.
- Parameters follow the same rules as a document's: scalars, enums and arrays of scalars, never
  objects. Ryot binds and defaults the arguments before the script runs.
- The script reads with the policy-safe host functions only: no HTTP and no writes. Ryot checks
  each row against its schema.
- Callers, assistants included, run it like any declared query. Ryot never asks to approve it.

### Read declared queries from screens

A [shared screen](/concepts/sharing#share-a-plugins-screen) shows only data from its plugin's
declared queries: visitors can't run queries a screen builds inline. Read a screen's data with
`client.data.queryDeclared`. It takes the query's contract, its parameters and decoder, from
`shared/`, and names the declared query. A recipe and a `defineQueryContract` result are both such
contracts:

```ts
client.data.queryDeclared(
  workoutDetailRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
  { kind: "plugin", query: "workout-detail", scope: "user", packageId: PLUGIN_PACKAGE_ID },
  { entityId },
);
```

`scope` is the scope the plugin is installed in: `"user"` for a private plugin.

A shared screen can read a query a script computes. A snapshot runs the script once, when the
screen is published; a live screen runs it for each read, within 10 seconds. The script reads the
owner's data, settings and preferences, limited to the shared plugin and its dependencies, and
cannot reach integrations.

## Paging

A row query returns one page as `{ items, pageInfo }`. A recipe that should page returns that page
from its `map`.

- `limit` is the most rows a page holds, at most 1,000 (`MAX_PAGE_ROWS`). The recipe sets the
  default, and a request's `pages` can ask for fewer.
- The server also cuts each page to a byte budget, so a page can hold fewer rows than its limit.
  Never treat a short page as the last one: follow `pageInfo.hasMore` and pass `pageInfo.nextCursor`
  as the next `after`.
- `readAllPages` from `@ryot-io/plugin-kit/ryotql` reads every page. Screens that show a long list
  read one page at a time with `useRyotInfiniteQuery` and `nextPageCursor`.
- A row that does not fit the budget on its own, its includes counted, fails with `row-too-large`.
  So does a query that cannot page and does not fit.
- A computed query pages its script's rows the same way. Each page runs the script again at the
  first page's clock; when its rows changed since, the page comes back empty with
  `pageInfo.stale` set, and the caller starts again from the first page.
- `aggregate()` has no default limit. A grouped aggregate may declare a `limit`, and then pages like
  rows, only when a cursor can resume it: every group is a scalar value rather than JSON (see
  [rollup joins](/plugins/reference/execution#rollups) for the other case). Without a limit it
  returns every group at once, and fails with `too-many-groups` above 1,000 groups.

```ts title="backend/read-items.ts"
const readItems = Effect.fnUntraced(function* (host: ScriptHost) {
  const { items } = yield* readAllPages((after) =>
    executeRyotqlRecipe(
      host.executeRyotql,
      itemsRecipe({ reference }),
      {},
      { pages: { items: { after } } },
    ),
  );
  return items;
});
```

## Recipe helpers

Shared recipes import their builders from `@ryot-io/plugin-kit/ryotql`. It exports query
builders and helpers, not application recipes.

| Helper                                                                              | Purpose                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Query builders, `defineRecipe`                                                      | Everything `@ryot-io/ryotql` exports                                                                                                                                                                                                                                                   |
| `IsoDateString`                                                                     | Date codec                                                                                                                                                                                                                                                                             |
| `RowOwnership`                                                                      | Codec for the [`ownership`](#ownership) of an entity, relationship or event                                                                                                                                                                                                            |
| Event expressions                                                                   | `eventIsAfter`, `latestEventField`, `eventOrderAscending`, `eventOrderDescending`                                                                                                                                                                                                      |
| `withinPeriod`                                                                      | A half-open reporting-period predicate that is empty for all time                                                                                                                                                                                                                      |
| `countAll`, `sumOf`, `countIf`, `NullableNumber`                                    | Common aggregate measures and their codec                                                                                                                                                                                                                                              |
| `foldedEvents`, `foldedEvent`                                                       | A read's fold coverage: the events it aggregates, or one event row. Given the plugin's fold declarations (`FoldRouting`), each event belongs to its session's fold when the session's schema folds the event's schema, and otherwise to its own entity's fold, as the kernel routes it |
| `foldBacklogPredicate`, `foldStatusMeasures`, `projectionProcessingState`           | Derive one `ProjectionProcessing` (`"ready" \| "pending" \| "failed"`) from an aggregate over the `foldBacklog` rows a coverage waits on                                                                                                                                               |
| `projectionProcessing`                                                              | The same value for row selections, over the events a row reads                                                                                                                                                                                                                         |
| `eventProcessing`                                                                   | The same value for one event row                                                                                                                                                                                                                                                       |
| `projectionProcessingMeasures`                                                      | Failed and pending counts of the rows an aggregate reads, for per-bucket processing                                                                                                                                                                                                    |
| `foldSubjectEventPredicate`, `foldEventImageSelection`, `foldEventSubjectSelection` | Read fold history; see [Folds](/plugins/reference/execution#folds)                                                                                                                                                                                                                     |
| `rollupSource`                                                                      | Read a fold's declared rollup rows from the `rollup` table; see [Rollups](/plugins/reference/execution#rollups)                                                                                                                                                                        |
| Reporting helpers                                                                   | `reportingParameterFields`, `reportingPeriodPredicate` and related builders                                                                                                                                                                                                            |

### Recipe rules

- `defineRecipe` omits a query whose value is `undefined` from the document and maps it as
  `undefined`. Use that for disabled comparisons instead of always-false predicates.
- Derive processing from fold coverage rather than from `event.projectionStatus`. An aggregate
  rooted at `foldBacklog` with `foldBacklogPredicate` visits only the unsettled subjects and the
  plugin's unfinished rebuild. `projectionProcessing`, `eventProcessing` and
  `projectionProcessingMeasures` check the backlog once per event or aggregated row, so they cost a
  lookup per row. Either way an event whose subject has settled counts as ready even if its fold
  wrote it no projection.
- Read fold progress from the `foldBacklog` table: one `pending` or `failed` row per `entityId` whose
  fold has not settled, keyed with its `pluginId`, and one row with a null `entityId` while a rebuild of
  that plugin's folds has not reached every entity. That row is `failed` once the rebuild has given up,
  and stays until the next rebuild of the plugin.
- Shared reporting recipes import the neutral helpers from `@ryot-io/plugin-kit/schema` and take the
  `ResolvedReportingSelection` that the client query resolved with the supplied clock during
  execution.
- Colocate result schemas, decoders and types with their recipes. Consumers never parse generic row
  values.
- Use `selectedRow` and `selectedOptionalRow` only when the query's filter pins one row: an ID, a
  unique key, or an entity the kernel keeps one of per user. Use `selectedRows` when the row count
  depends on data a provider or person can repeat, such as the groups a title belongs to. A
  single-row query that finds a second row fails the whole recipe, naming the query.

## Ownership

Entities, relationships and events have an `ownership` field instead of the ID of the user who owns
them. Its value is relative to the person the query runs for:

| Value    | Meaning                                                                                                     |
| -------- | ----------------------------------------------------------------------------------------------------------- |
| `global` | Belongs to no one, such as data a provider supplies                                                         |
| `own`    | Belongs to the person the query runs for                                                                    |
| `user`   | Belongs to some user. Only system plugin scripts, which run for no one, see it, on events and relationships |

A query reads the person's own rows and global rows, and that will not change: if Ryot later lets
people share data, shared rows will only come from new sources that a query must name, and they will
carry a new `ownership` value. Treat `own` as "this person's data". Don't treat "not global" as
"mine", and decode `ownership` with `RowOwnership` rather than a narrower list of values.

```ts title="shared/library-recipes.ts"
const library = table("entity", "library");

selectedRow(library, {
  orderBy: [ascending(column(library, "id"))],
  selection: {
    entityId: selectedField(column(library, "id"), EntityId),
    ownership: selectedField(column(library, "ownership"), RowOwnership),
  },
  where: and(
    entitySchemaPredicate(library, "library", { kind: "self" }),
    eq(column(library, "ownership"), literal("own")),
  ),
});
```

## Operation recipes

Operations change data or call outside services; reads are queries. `@ryot-io/plugin-kit/operations`
provides an Effect-based typed operation invoker.

- `defineOperationRecipe` pins the package ID, operation slug, and input/output Effect Schemas.
- `invokeOperationRecipe` encodes the input, calls the supplied transport, and decodes the output.

```ts title="backend/contracts/operation-recipes.ts"
import { defineOperationRecipe } from "@ryot-io/plugin-kit/operations";

export const deleteNoteRecipe = defineOperationRecipe({
  packageId: PLUGIN_PACKAGE_ID,
  operationSlug: "exercise-note-delete",
  input: ExerciseNoteDeleteInput,
  output: ExerciseNoteOutput,
});
```

## Entity presentation sources

Each `client.entities[slug]` registration with a grid or list presentation declares
`presentation: { entity, owner, ownerIncludes?, settings? }`.

| Field           | Rule                                                                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `entity`        | RyotQL field selections rooted at `table("entity", "entity")`. Reads only public subject columns, without correlated queries, parameters, relationships or events. |
| `owner`         | Field selections rooted at the same table. May use owner-scoped reads and nested includes.                                                                         |
| `ownerIncludes` | Optional nested includes for the owner source                                                                                                                      |
| `settings`      | `true` captures normalized plugin user settings, for owner scope only. Requires a `userSettingsSchema`.                                                            |

```ts title="manifest/plugin.ts"
entities: {
  exercise: {
    detailPage: "exercise-detail",
    listPresentation: "entity-row",
    gridPresentation: "entity-card",
    presentation: {
      owner: presentationSource("exercise").fields,
      entity: entityPresentationSource("exercise").fields,
    },
  },
},
```

- Reuse a shared selected source for its fields and client decoder.
- Definition-set validation checks complete projections during build and ingestion; no fields are
  silently removed.

### Presentation exports

Presentation exports use `defineEntityPresentation({ prepare, component, entity? })` from the client
SDK.

- The optional `entity` pair renders the public source when it differs from the owner source.
- Preparation is pure. It receives references, selected data and captured context.
- Share UI components between variants.
- Saved views declare table fields and selection controls; they do not embed card projections.
