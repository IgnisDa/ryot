# RyotQL Recipes

Application recipes keep their result schemas, decoders, and decoded types next to each query.
They build documents through `@ryot-io/ryotql`; consumers use decoded results rather than parsing
generic rows.

Exact domain recipes take an explicit `PluginIdentityReference`. Authored saved views and trusted
sandbox calls may use `self`. Browser contributors supply their prepared local identity binding;
portable ad-hoc requests select a permanent `publisher/name` package ID and explicit `system` or `user` scope.
Definition joins compare both the local name and exact owner, with explicit null equality for kernel
definitions. A missing owner is not a kernel selector.

Generic cross-plugin entity reads and browser results remain broad. They carry each selected entity's
stored owner so presentation dispatch does not use the current workspace's identity. Kernel
collections and memberships are selected with explicit kernel predicates; membership joins use
`collectionMembershipPredicate`.

Runtime provider search takes an `EntitySchemaReference`.
Saved-view detail lookups take a tagged `SavedViewReference`; list filters use local plugin IDs, not
display slugs. Plugin catalogs expose permanent package IDs, local IDs, scope, and typed home views.

## Static recipes and execution

Recipes declare parameters once with `parameters(schema)` and pass their schema to
`defineRecipe({ parameters, controls, queries, map? })`. Runtime IDs, search text, reporting selections,
and windows are arguments to `client.data.query(recipe, arguments, { pages, filter, sort })`.
Structural factories accept identity, schemas, or source declarations. Clients never bind documents.
See [the foundation API](../ryotql/README.md) for authored grammar and server binding.

## Saved views and controls

Saved-view renderers execute a named query by saved-view reference and describe its controls through
`client.data.describe(source)`. Settings identify the search parameter. The authored selection owns
ordering and predicates. Definition materialization adds subject guards and the reserved provenance
fields from `contract/modules/saved-views/entity-browser-fields`.

A saved-view request can set `source.result` to `"count"` or `"ids"` for the renderer's selection.
The count uses distinct entity IDs for entity browsers and counts rows for results tables. The ID
projection keeps the selection's ordering and returns entity IDs or the table's configured row keys.
Results and page requests use the authored query name in all modes.

`librarySearchQueries({ source, entity, searchExpressions, search, image?, subtitle? })` authors a ranked
`librarySearch` query and a `librarySimilar` query for names that `resemble` the text, closest
spelling first. Each hit's `rank` compares across views, lower first. Global search
requests the rows and count of the first, and the rows of the second only when no view has a match.
`decodeLibraryHits` decodes a page of either query with its next cursor, and `decodeLibraryCount` the
count.

Controls declare browse targets, projected-output targets, or a flat composite of both. An outputs
target can name a rows projection with `query`.
Optional output sort metadata supplies labels and the default direction. Renderers consume described
fields and sort choices; server binding compiles request values under caller authority.
`queryFilterFields` adapts described fields for the shared filter UI. `filters` owns URL/draft helpers,
`collectionsFilterField`, and the static linked-choice recipe. Compilation belongs to
`@ryot-io/ryotql/filters` and `/sort`.

`/controls` resolves browse and output control targets against effective entity-schema browse
declarations; the kernel uses it at execution and describe time. `/stored-validation` validates every
authored branch of a stored document and each control filter, sort, and branch sample against the
catalog. `/browse-validation` checks entity-schema browse declarations. Ingestion, saved-view writes,
pages, and `ryot plugin build` share these functions.

`loadEntityWatches` batches distinct population IDs into reads of at most 100 rows.
`loadEntitySchemaBrowse` batches schema selections into the same row bound, reads each batch to its
last page, and retains missing definitions as neutral browse entries. Provider materialization and
library-link lookups expose 100-row pages; callers read them with `readAllPages` from
`@ryot-io/ryotql/paging` to retain every matching entity, including multiple entities with the same
external ID.

## Collections

`collectionArguments(collectionId)` returns the raw membership join ID and the tagged entity-source
reference. Collection recipes use one canonical members/count/memberIds document, with
`selectRecipe` selecting a result while retaining rows metadata for controls. Membership properties
use the `membership.<property>` output namespace; addedAt declares its filter and sort metadata.
The server resolves saved selections and collection order revisions and validates cursor identity.

## Recipe tests

`bindRecipe(recipe, arguments, context?, requestValues?)` uses the canonical binder for executable
shape assertions while preserving recipe metadata and decoding. Its default clock is fixed; the
optional context supplies another clock, reporting zone, or source/control resolver. The fourth
argument carries real request filter, sort, and pages. `bindTestRequest` binds recorded inline
requests for transport fixtures. These helpers are test-only.

`recipeResponse(recipe, overrides)` supplies empty rows/grouped results for every declared query,
using their declared limits. Supply every ungrouped aggregate explicitly; the helper does not guess
scalar values. Overrides are preserved verbatim, including deliberately malformed test results.

`inMemoryRyotql({ pluginId, tables })` is a sandbox `executeRyotql` host for script tests: it binds
the request like `bindTestRequest` and answers its single rows query from rows keyed by catalog table
name, paging by row `id`. It evaluates inner joins, equality, `in`, `and`, null checks, JSON paths,
casts, and counting aggregates, and throws on anything else.

`assistantConversationsRecipe` lists conversation metadata and derived `status` (`idle`, `working`,
`awaiting-approval`, `awaiting-input` or `failed`, from the latest turn) ordered by latest update,
with stable ID ordering. `assistantActivityRecipe` lists conversations that are working or waiting
for a decision or an answer.
`assistantConversationRecipe` takes `{ conversationId }`; its named results are `conversation` and
`messages`. `conversation` includes up to 20 undelivered queued messages with their turn and capture.
`messages` pages the conversation's user and assistant messages newest first (40 per page), so each
row holds at most one model response. Each row includes its turn's status, failure, times and opening
message sequence; an assistant message that made tool calls also includes that round's tool calls,
its capability calls with their pinned call and current approval revision, and the plugin previews
its tool results produced. Tool calls carry only the result fields the transcript shows (`status`,
`error`, `interrupted`, `declined` and question `answers`), never a result body.
`assistantToolResultRecipe` takes `{ toolCallId }` and reads that call's bounded result, or `null`.
`assistantUsageRecipe` takes `{ conversationId }` and sums the tokens of its recorded provider
requests.
`projectAssistantTranscript` groups loaded pages into turns of the ordered transcript entries clients
render: replies, grouped steps, approvals placed after the step that requested them, plugin previews,
sent preview captures, user messages delivered mid-turn, compaction markers, the latest `todo` plan
and `question` cards with their answer state, plus the turn's queued messages. A turn whose opening
message is not loaded yet is marked `partial`. Exported decoded types are `AssistantConversationList`
and `AssistantConversationDetail`.

## Entity presentation data

`presentations` owns the identity and batched projection recipes. A rows output requests
`presentation: { entityId: "id", scope: "entity" | "owner" }`. The executor resolves
stored entity ownership and the plugin's declared source in the same transaction and clock.
`entity` reads public subject fields; `owner` may include owner events, relationships, and explicitly
requested plugin settings. The response envelope contains plugin/schema identity, scope, data, and
execution context. Browser and collection decoders retain this envelope separately from table cells.
