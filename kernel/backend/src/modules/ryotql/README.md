# RyotQL

RyotQL is the only read surface for persisted rows. `POST /ryotql/execute` and `POST /ryotql/plugin/execute` are the authenticated user APIs for the kernel and plugin audiences; `POST /instance-admin/ryotql/execute` is the admin API. Only non-row data (streams, file bytes, workflow job results, process state, health, and public config) stays on dedicated HTTP endpoints.

## Document And Result Shape

A document has a non-empty `queries` record. Each named query has `from: { table, alias }`, optional `joins` and `where`, and one `rows` or `aggregate` output.

```json
{
  "queries": {
    "entities": {
      "from": { "table": "entity", "alias": "entity" },
      "output": { "type": "rows", "fields": [], "orderBy": [], "pagination": { "limit": 20 } }
    }
  }
}
```

Requests are `{ source, arguments?, filter?, sort?, pages? }`. The `executeRyotql` sandbox host
decodes a `PluginExecutionRequest` for plugin and kernel scripts and stamps inline parameter text
with the run's catalog namespace (`principalMessageNamespace`); other scripts send an
`ExecutionRequest`. Sources are inline authored documents (with an optional named `query`), an owned saved-view reference and query name, or a declared plugin
query identified by scoped package ID and declaration name. A document declaration executes its
whole named document; a script declaration is a computed query (see below).

`RyotQLService` is the single entry point for HTTP, agent and kernel reads. It authorizes a request,
then hands it to `RyotQLEngine`, which resolves the source and executes documents. The sandbox
`executeRyotql` host reads through `RyotQLEngine` directly, so a script reaching a computed query
fails with `source-unavailable` and scripts never run scripts.

## Computed Queries

A plugin's `query` script computes a declared query: its manifest entry names the script, its
`parameters`, and a JSON schema for the rows of each named query. The service binds the request's
arguments against those parameters, refuses `filter` and `sort`, and runs the script through the
`ComputedQueries` port, which boot provides from `plugins/queries/computed.ts`: the script runs on
the interactive lane under the reader's pinned principal, whose subject carries the caller's access
class, and a draft's query runs as its owner's dry run pinned to the draft revision. A publication
visitor's query (`executeForVisitor`) runs on the background lane as a `publication-visitor`
subject carrying the owner, the owner's language and the composed plugin set, whose `executeRyotql`
reads run through the engine under that set and may name only inline documents and those plugins'
declared documents, never binding an entity-source parameter; a ten-second limit covers the whole run. A demo reader's run that fails on a
read demo readers may not make fails with `DemoOperationProtected`, as that read does. The script must
return exactly the declared query names, each an array of rows its row schema decodes without
excess properties (checked per revision); any other output fails with `computed-output-invalid`.
A script that fails answers `execution-failed`, with the script's `logs` only for a draft's query,
which only its owner runs.

`computed-page.ts` pages the rows with the same budget split and `page-cut.ts` cut as documents, or,
for a publication snapshot (`captureDeclared`), with the share of the snapshot's budget the document
leaves each pageable result. Its
HMAC-signed cursors carry the offset, a hash of the rows they page, the run's `now`, and the request
identity. A continued page reruns the script at that `now`, and the script's own RyotQL reads bind
`now` to its run start, so pages read the data the first page read; rows that hash differently
return an empty `stale: true` page.

A `plugin-draft` source wraps an inline or declared plugin source with a `PluginDraftIdentity`
(`pluginId`, `revisionId`, `draftRevision`). It resolves only while that revision is the owner's
workspace build of that draft revision (`isOwnDraftRevision`), and then runs its inner source with a
draft `DefinitionReadContext`: the build's schemas replace its plugin's effective ones, the draft
plugin binds as a local reference before its first activation, and plugin queries of the draft's own
package come from the build's declarations. A newer build makes it `source-unavailable`. The draft
frame host wraps every query of a previewed plugin draft this way. Only the kernel sends it:
`PluginExecutionSource`, which plugin frames and every script's `executeRyotql` arguments decode, has
no such source.

Source loading, account reporting-zone lookup, controls, source entities, binding, semantic/access
validation, identity binding and execution share a repeatable-read, read-only transaction. Inline named
selection keeps the full document available for explicit control projections without executing other
queries. The pure binder receives the Effect clock; the planner receives only executable language.
A rejected document, argument, control or source fails with `invalid-query` and a `message` naming
the query and the rule it broke; plugin scripts and agent `execute` code receive that message.
The response is `{ data: { [queryName]: result } }`. Queries run sequentially in declaration order;
any failure fails the request, with no partial results.

`/ryotql/describe`, `/ryotql/plugin/describe` and `/instance-admin/ryotql/describe` take
`{ source, arguments? }` and return parameter schemas, resolved filter fields and sort choices.
Collection membership metadata requires the arguments that bind its collection, so its schema can be
loaded under authority.

Controls may target browse schemas, an explicit named rows projection (`outputs.query`), or a flat,
nonempty composite of those targets. Projection aliases must bind the same actual tables in each
consuming query. Duplicate keys and sort IDs are refused. Browse subjects gain the platform Collections
filter and name sort once. Membership output fields use `membership.<property>` and are checked
against the persisted schema of the collection the projection independently binds as its membership
target, which the caller must own.

An `entity-source` string is encoded exclusively by `EntitySourceReference` in
`@ryot-io/contract/modules/ryotql/entity-source`: tagged JSON for a collection ID or saved-view
reference. Raw IDs are not source references. A source compiles into the consuming statement as a
subquery over the owner's collection order (`collectionSubjectsDocument`) or the saved view's stored
arguments/filter/sort, under the source's own authority, with cycle detection, depth 16 and at most
64 source resolutions. Sources load no rows into the server and have no subject limit. Only
`entityId` and `rank` are exposed.
Collection order revisions and recursive source identities participate in cursor identity.

Cursors are HMAC-signed with a domain-separated payload. Their fence includes source identity and
selected name, owner/scope, normalized arguments, filter and sort, and the unbound resolved
control expressions of the effective targets used by the selection. Retained user-subject execution
overlays its executing plugin’s pinned control schemas while foreign definitions remain current. Page positions and the executing
clock do not enter the fence, so rolling queries retain stable cursor selections. Responses include
`execution: { now, timeZone }`, the server epoch milliseconds and reporting zone used for binding,
including empty results and continuation pages. Concrete `dateAdd`
uses elapsed hours/days/weeks and UTC calendar months/years; it does not perform zone-aware calendar
addition across DST.

Stored validation projects every choice and optional branch under a 256-branch budget and checks
control targets independently, including filter and sort alternatives. Each alternative validates only
its compiled predicate, ordering, or value expression against the already-bound branch query. Standalone browse and row-source
declarations have no caller parameters or controls; undeclared placeholders are refused. Their clock
and reporting-zone expressions bind only after authoritative context is supplied. Calendar and signal
row-source ordering and bounded windows remain kernel-owned.

Rows select `{ key, expr }` fields or `{ type: "wildcard", tableAlias }`. A wildcard expands only the approved fields for that alias; hidden physical and authorization columns remain inaccessible. Duplicate output keys fail validation.

| Output      | Required shape                                                   | Result                                                              |
| ----------- | ---------------------------------------------------------------- | ------------------------------------------------------------------- |
| `rows`      | `fields`, `orderBy`, `pagination: { limit }`, optional `include` | `{ type: "rows", items, pageInfo: { limit, hasMore, nextCursor } }` |
| `aggregate` | Non-empty `measures`; optional `groupBy`, `orderBy` and limit    | `{ type: "aggregate", items, pageInfo? }`                           |

## Scopes And Visibility

A document cannot provide a user ID, plugin identity, execution scope, or grant. Authorization applies independently to every root, join, include, and correlated query before caller predicates. Visibility is default-deny: a table is readable only in scopes it declares, and restricted fields fail validation as unknown fields and are omitted from wildcards.

| Scope          | Callers                                                                                           | Reads                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| User, `kernel` | Kernel UI, API keys, and OAuth through `/ryotql/execute`                                          | Tables with a user policy, except `admin` fields                                                     |
| User, `plugin` | Client-plugin iframes through `/ryotql/plugin/execute`, user-subject sandbox scripts, saved views | Plugin-readable tables only, except `kernel` and `admin` fields                                      |
| Admin          | `/instance-admin/ryotql/execute`                                                                  | Tables with an admin policy and all their fields; entity text is canonical                           |
| System plugin  | Pinned system-scope scripts with `executeRyotql`                                                  | Global entities whose schema the plugin owns, plus events and relationships whose definition it owns |

User and plugin audiences read their own rows and global rows by default, and that stays the
default: data another user shares with the reader will only ever arrive through explicit new
sources, which mark its rows with a new `ownership` value, so existing documents and sources never
start returning it.

Publication visitors execute only the publication's declared queries (the kernel publication
page's or the published plugin's manifest queries) as their owner in the plugin audience, so the owner's rows read `ownership: "own"`. The user scope's `plugins` restricts
them to kernel rows and rows the publication's composed plugins own; it also limits the plugins
their identity references bind. The publications module owns bindings,
snapshot capture and visitor limits; there is no publication execution scope or subject relation.

System-plugin ownership checks use the exact local plugin ID and pinned declarations, including the containing entity schema for events. Definition queries use the caller's pinned own revision. Trusted user-subject definition contexts also replace only the caller's own definitions with that pin; foreign definitions use their current effective revision.

| Table                                                                                                      | User visibility                            | Plugin | Admin | Restricted fields                                                                     |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------ | :----: | :---: | ------------------------------------------------------------------------------------- |
| `entity`                                                                                                   | Owned and global                           |  yes   |  no   | —                                                                                     |
| `relationship`                                                                                             | Owned and global                           |  yes   |  yes  | —                                                                                     |
| `event`, `savedView`, `notificationChannel`, `importRun`                                                   | Owned                                      |  yes   |  no   | —                                                                                     |
| `relationshipProjection`, `foldBacklog`, `rollup`                                                          | Owned                                      |  yes   |  no   | —                                                                                     |
| `importIssue`                                                                                              | Through the owned import run               |  yes   |  no   | —                                                                                     |
| `plugin`                                                                                                   | Owned and system packages                  |  yes   |  yes  | admin: `environmentConfigRevisionId`                                                  |
| `pluginInstallation`                                                                                       | Owned, not uninstalled                     |  yes   |  yes  | kernel: `config`, `configuredSecrets`; admin: `activeConfigRevisionId`                |
| `integration`                                                                                              | Owned                                      |  yes   |  no   | kernel: `providerSpecifics`, `webhookToken`                                           |
| `notificationSubscription`                                                                                 | Owned                                      |  yes   |  yes  | admin: `userId`                                                                       |
| `entitySchema`, `eventSchema`, `relationshipSchema`, `signalSchema`, `calendarSource`                      | Effective definitions of the user          |  yes   |  no   | —                                                                                     |
| `sandboxProvider`, `sandboxProviderOperation`                                                              | Providers of the user's executable plugins |  yes   |  no   | —                                                                                     |
| `user`                                                                                                     | Self                                       |   no   |  yes  | admin: `disabledAt`, `twoFactorEnabled`, `authState`; kernel: plugin publisher fields |
| `oauthConnection`                                                                                          | Owned                                      |   no   |  no   | Only `id` and effective `status`; denied to demo credentials                          |
| `apiKey`                                                                                                   | Owned                                      |   no   |  no   | Display metadata only, never key hashes; denied to demo credentials                   |
| `backupRun`, `pluginPendingActivation`, `pluginWorkspace`                                                  | Owned                                      |   no   |  no   | —                                                                                     |
| `pluginWorkspaceFile`                                                                                      | Through the owned workspace                |   no   |  no   | `text` only for text files; never raw contents                                        |
| `publication`, `publicationLink`                                                                           | Owned, directly or through publication     |   no   |  no   | Link secrets are stored only as hashes and are never fields                           |
| `notification`, `notificationDelivery`                                                                     | Owned, directly or through notification    |   no   |  no   | No source identity, account token, credentials or raw diagnostics                     |
| `importSource`, `integrationProvider`                                                                      | Of the user's executable plugins           |   no   |  no   | —                                                                                     |
| `entityTranslation`, `sandboxScript`, `userLifecycleOperation`, `migrationReport`, `migrationReportDetail` | —                                          |   no   |  yes  | —                                                                                     |

`@ryot-io/ryotql/catalog` declares each table's logical fields, kinds, and audience access; semantic validation reads only that declaration. The kernel `catalog.ts` binds every logical table and field to its relation, SQL resolver, source, and visibility policy, and its types require a binding for each. Sandbox script bodies are never fields, including for admin readers. Artifact keys, raw or decrypted configuration and integration settings, and the script and configuration pins of executable definitions are never fields; configuration and integration settings are read through their write-time redacted projections.

`sandboxProviderOperation` reads a user-scoped view of the active manifest and its matching provider scripts. Operations have no separate persisted identity or timestamps.

## Expressions And Predicates

Expression kinds are text, date, number, boolean, JSON, and null. Kind inference is shared by validation and compilation; unknown aliases or fields are validation errors.

Scalar expressions include columns, JSON literals, `jsonPath`, casts, `coalesce`, `concat`, conditionals, `kebabCase`/`titleCase` transforms, `floor`, `round`, integer conversion, null checks, arithmetic, `dateBucket`, `localHour`, `localDate`, `currentDate`, and correlated `exists`, `first`, or aggregate queries. Correlated aliases are lexical: ancestors are visible, siblings and forward joins are not. `first` requires ordering and receives primary-key tie breakers. A cast evaluates its operand once, so casting a correlated value does not repeat its query.

`pluginId` selects an exact local owner as text through a typed `self`, `local`, or scoped `package` reference. Binding uses one persisted identity catalog inside the execution transaction. User identities include ready hidden installations, but not quarantined, uninstalled, or another user's private installations. This does not change definition visibility or execution authority. `self` requires a trusted plugin context; admin queries cannot select a user-scoped package. Unresolved references return `unresolved-query-owner`, never SQL null or kernel ownership. Ordinary JSON literals are unchanged. Cursors include the resolved owner identity.

Predicates include `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `contains`, `startsWith`, `in`, `isNull`, `isNotNull`, `and`, `or`, `not`, and `exists`. Null comparisons are false before `not`; empty `and` is true, while empty `or` and `in` are false. Text uses deterministic C collation. `contains` is escaped case-insensitive substring matching for text and structural containment for JSON. `startsWith` is the matching escaped case-insensitive prefix test and accepts only text operands. JSON equality is structural.

`jsonPath` traverses public JSON object keys or array indexes. Missing paths and JSON null produce null. It does not consult property definitions. Casts to text, number, boolean, date, or JSON return null for incompatible, malformed, or out-of-range values instead of failing SQL. Arithmetic uses safe numeric values; invalid operands and division by zero return null.

JSON arrays use `jsonElement` plus the `jsonExists`, `jsonFirst`, and `jsonCount` operators. `jsonElement` denotes the current array item and is valid only inside one of those operators. `jsonExists` tests whether any item matches an optional predicate, `jsonFirst` projects the first matching item under an explicit ordering, and `jsonCount` counts matching items. Element expressions reuse the scalar language (`jsonPath`, casts, comparisons, outer table columns) and stay visible inside nested correlated queries. A missing, null, or non-array value behaves as an empty set: `jsonExists` is false, `jsonFirst` is null, and `jsonCount` is zero. `jsonFirst` results carry the selected kind, so a date projection such as the next scheduled `startsAt` is a first-class filter, order key, and cursor value. Element nesting must not exceed 3.

A `jsonElements` join (`{ type: "jsonElements", mode, alias, expr }`) instead emits one row per item of a JSON array. `expr` must be a JSON expression over aliases already in scope and is field-checked with the same audience and credential rules as any other expression. The alias exposes only `value` (the item, null for a JSON null) and `ordinal` (its 1-based position), wildcards included. With `mode: "inner"`, an empty, missing, null, object, or scalar value yields no rows, so the parent row drops out, including when `expr` reads a left-joined table that matched nothing. With `mode: "left"`, such a parent appears once with `value` and `ordinal` null; non-empty arrays behave as in `inner`. These joins count toward the join limit and are allowed in roots, includes, and correlated queries.

`dateBucket` accepts hour, day, week, month, or year plus an IANA zone and returns the local boundary as an ISO UTC instant; weeks start Monday and daylight-saving offsets are respected. `localHour` accepts a date expression and IANA zone and returns the local hour from 0 through 23, so repeated DST hours share one hourly category. `localDate` returns the local calendar date as `YYYY-MM-DD` text, null for a null date. RyotQL does not infer source precision, so callers pass date-only values explicitly. Invalid zones and non-date inputs fail validation.

`currentDate` takes no operands and returns the server's current UTC day as a date at UTC midnight, the same shape as `castDate` of a date-only string, so `castDate(publishDate) <= currentDate()` is a plain date comparison. It is evaluated once per statement.

## Joins, Includes, And Pagination

Inner and left joins support any visible catalog tables and normal SQL multiplicity. A join may refer to its new alias and aliases already in scope. Caller aliases never reach SQL; every table and element alias compiles to a generated name. Authorization is inside each table occurrence, so an invisible right row in a left join becomes null without removing the left row.

Includes are correlated row queries with their own root, optional joins/predicate, fields, non-empty order, explicit limit, and optional nested includes. They return `{ items, pageInfo: { limit, hasMore } }`; no match returns an empty list. Sibling aliases are isolated.

Root rows use `{ limit, after? }` and return `{ items, pageInfo: { limit, hasMore, nextCursor } }`. Pagination is forward-only and cursors are opaque and validated. The backend fetches `limit + 1`, returns at most `limit` within the page budget below, and emits a cursor only when another row exists. Primary-key tie breakers, followed by the `ordinal` of each of the query's own `jsonElements` joins, make multiplied rows deterministic in roots, includes, and `first`. Only a non-null literal, a primary key field or `NOT NULL` catalog column that is not declared nullable, of a table that is not left-joined, `pluginId`, `currentDate`, `exists`, `isNotNull`, `jsonExists`, and `jsonCount` count as non-nullable order expressions; they compile to plain `ASC` or `DESC`, which a plain btree index serves in either direction. Every other order expression, including aggregates, `first`, arithmetic, and `coalesce`, sorts nulls last. Kernel indexes on `NOT NULL` order columns therefore use plain ascending columns, with text tie-breakers such as `id` declared `COLLATE "C"` to match the compiled order. SDK-built roots default to 20 and primary-key ascending order. Persisted saved-view documents must omit cursors.

Collection-backed selections carry their current `sourceRevisions` in page info and signed cursors.
Cursor identity fences the source definition, bound arguments, controls, and authority independently
of these revisions. After signature and identity validation, an older source revision returns an
empty page with `stale: true` and the current revisions. Malformed or incompatible cursors still fail
with `invalid-cursor`.

Every caller names a `PageAudience`, whose JSON byte budget comes from `PAGE_BUDGET_BYTES` in
`@ryot-io/ryotql/paging`: HTTP reads use `screen`, sandbox `executeRyotql` and agent capabilities
use `sandbox`, publications use `publication`, and kernel reads that consume every row use
`internal`, which has no budget. `RyotQLEngine` runs a document's unpageable queries first and
measures each whole entry, then splits what the response envelope and those entries leave evenly
across its pageable queries. Each pageable query runs with its share as a coarse SQL cut, which keeps
rows while the JSON text of the rows before them stays under the share. Presentation enrichment runs
in chunks of 100 rows and stops once the presented rows pass the share, and `page-cut.ts` keeps the
longest leading page whose final rows and cursor fit the share, setting `nextCursor` from the last
row kept. Only a row, an empty page, or an unpageable entry that cannot fit on its own fails, with
`row-too-large` naming the query and, as `limitBytes`, the bytes its entry had. Stale pages pass
through uncut.

## Derived Fields

`entity`, `relationship` and `event` expose `ownership`, the row's owner as its reader sees it, instead
of a raw owner ID: `global` for rows without an owner, `own` for the reading user's rows, and `user`
for other users' rows, which only readers acting for no user (system plugin runs and admins) can
read. Owner IDs are not catalog fields in any audience; the kernel derives the scope it needs from
`ownership` and the user it executed for.

`eq`, `neq` and `in` comparisons of `ownership` with text literals compile to conditions on the
owner column (`global` is `user_id IS NULL`, `own` is `user_id = <reader>`, `user` is `user_id <>
<reader>`, or `IS NOT NULL` without a reader; `neq` is the exact complement), so they keep index
conditions and row estimates; an unknown value matches nothing. A left-joined alias compares the
computed value instead, which is null for an unmatched row.

For users with a non-canonical language, entity `name` falls back to canonical text and translated `properties` overlay canonical keys. Selection, filtering, ordering, and JSON paths see the same resolved values.

`populationStatus`, `relatedPopulationStatus`, and `translationStatus` are objects with `{ availability, state }`. `availability` is `missing`, `partial`, `complete`, or `none` and describes entity data; related availability is `none` for a schema its provider does not populate related data for. `state` is `idle`, `queued`, `running`, `retrying`, `succeeded`, `failed`, or `cancelled` and describes the latest applicable request. Availability is shared entity state; request activity is scoped to the requester. Translation activity also matches the requested language and canonical content generation. Missing data alone does not imply a running request.

Population availability is `complete` when the root population stamp exists, `partial` when provider properties exist without that stamp, `missing` when provider content is absent, and `none` without provider or external ID. Related availability is `complete` after the full related population finishes, `partial` while related data exists before that completion, `missing` when related provider data is absent, and `none` without provider or external ID. Translation availability is `missing` when applicable populated content has no current overlay, `complete` when translated content exists, and `none` for canonical readers, inapplicable providers, unpopulated entities, or a successful empty negative-cache result. A successful empty result has request state `succeeded`, distinct from `failed`. Failure codes and timestamps are not catalog fields.

Canonical `contentGeneration` advances only when entity `name` or canonical `properties` change. Translation work pins that generation; an overlay records `sourceContentGeneration`, and commit rejects an overlay if the entity has since changed. Thus a stale translation cannot replace one for newer canonical content.

`plugin` revision fields (`name`, `icon`, `description`, `version`, `contentHash`, `ingestedAt`, `hasClient`, `configSchema`) come from the active revision and are null without one. `savedView.packageId` and `integration.packageId` derive from the exact installation.

`event.projectionStatus` and `eventStream.projectionStatus` use the same freshness gate; the stream field reports one status per stream, so a reader can detect pending or failed processing without visiting every event.

`relationshipProjection` reads the user's stored relationship projections: `value`, `relationshipSchemaSlug`, `relationshipSchemaPluginId` (the folding plugin), `subjectEntityId` (the relationship's source), and the declared keys as `filterKey` (text) and `sortKey` (date), null when the schema declares none or the value omits them. Filtering by plugin, schema and filter key and ordering by `sortKey` and `subjectEntityId` descending serves a page from `derived_value_key_idx` with at most an incremental sort. `foldBacklog` lists the user's subjects whose fold is `pending` or `failed`, keyed by `pluginId` and `entityId`, plus one row with a null `entityId` for each plugin rebuild that has not queued every subject yet.

`rollup` reads the user's fold rollup rows, keyed by the folding plugin as `pluginId`, `rollup` (the
declared slug), `subjectEntityId` and the fold's `rowKey`, with the declared values in `dimension1` to
`dimension4` (text) and `measure1` to `measure32` (number) in declaration order, `at` for a timed row
and `day`, its reporting day at UTC midnight in the owner's reporting time zone, both null when
undated. Filtering by plugin, rollup and a `day` range reads `derived_rollup_day_idx`.

Definition catalog tables read the committed [catalog views](../plugins/README.md#catalog-views), including inside sandbox runs. `savedView` reads from `user_saved_view_effective`, combining custom user rows with listed built-in definitions and optional per-user order and visibility overrides. A definition change is visible without copying it into each account.

`calendarSource` reads from `user_calendar_source_effective`: the active revision's calendar sources of the user's effective installations, keyed by `pluginId` and `slug`, with `isHidden` from the user's per-source override. It has no `id`, so queries order by explicit fields.

`pluginInstallation.homeSavedView` is the effective tagged custom, kernel, or plugin view reference: the selected view when usable, otherwise the exact installation owner's built-in view named by the active manifest's `client.homeView` when usable, otherwise null. A usable view is enabled and uses a kernel renderer or a `page` export of a ready and enabled plugin of the same user.

`importSource.missingPluginConfigKeys` lists required keys absent from the exact configuration revision, using `RYOT_PLUGIN_*` names for system plugins and config field names for private plugins. `isStartable` requires a workflow script and no missing unconditional keys. Both catalogs expose secret-free `readinessMetadata`; their recipes evaluate unconditional picker requirements or the supplied selected settings with the shared ingestion readiness evaluator. Integration readiness also uses owned, connected, unexpired account projections. `integrationProvider.hasScript` is true for push providers or when the provider script exists.

`user.authState` is `credential`, `oidc`, `mixed`, or `none` from linked accounts, and `migrationReport.totalDetails` is null for uncoded rows and otherwise the stored count or zero.

`user.pluginCatalogVersion` is the kernel-only plugin catalog version described in the [plugins README](../plugins/README.md#client-catalog).

`user.twoFactorStatus` is a kernel-only, non-demo `{ enabled, available }` projection. `enabled` normalizes the stored flag to a boolean; `available` requires a linked credential account. `user.passkeyCount` is a kernel-only, non-demo count of the user's passkeys; passkey credentials and public keys are not catalog fields. `oauthConnection.status` reports `expired` when its expiry has elapsed at statement time unless the stored status is `failed`. Null expiry preserves the stored status. OAuth credentials, codes, verifiers, hashes, and refresh leases are not catalog fields.

## Aggregates

Root and correlated aggregates support count, count distinct, sum, average, minimum, and maximum. Counts return zero for an empty set; other measures return null. Sum and average cast safely to numbers, minimum and maximum preserve the operand kind (so `maximum(date)` is a date), count distinct ignores null, and joins retain normal multiplicity.

Ungrouped aggregates return one item without page info and accept no cursor. Grouped aggregates require group fields and ordering by group or measure key; they do not support arbitrary-expression ordering, and JSON groups cannot order. Group keys not already ordered break ties in ascending order. A grouped aggregate declares a limit only when every group resumes from a cursor (`groupedAggregateResumable` in `@ryot-io/ryotql/grouped-aggregates`): a scalar group, or one whose join runs after grouping. With a limit it pages like rows; the limit counts unique combinations of all group fields. Without one it returns every group at once and fails with `too-many-groups` above `MAX_PAGE_ROWS`. Results use `{ items, pageInfo: { limit, hasMore, nextCursor } }`.

## Compilation

Binding turns parameters into literals. Before planning, `folding.ts` evaluates the comparisons, `in`, and null checks of a bound query whose operands are all non-null boolean, number, or text literals, drops the constant members of `and` and `or`, and resolves `not` around a constant, so a predicate the arguments decide, such as a boolean toggle, is neither planned nor sent. Comparisons with a null literal stay for PostgreSQL. A conditional whose condition becomes constant keeps both branches, because its `CASE` fixes the result's SQL type and JSON null handling; PostgreSQL drops the branch `CASE WHEN true` or `CASE WHEN false` rules out. An `in` over a non-JSON operand with one member compiles to plain equality, which lets a btree index return its rows in order. An `in` over several non-null literals of one kind binds them as one array (`= ANY($n::text[])`, or `jsonb[]` for a JSON operand), so the statement text does not depend on the list's length; a list holding a null literal, mixed kinds, or non-literal values compiles to `IN (...)` with one parameter per member, and an empty list stays false.

`planner.ts` turns each validated named query into an immutable plan before any SQL is emitted; `executor.ts` only reads that plan. A plan scope exists for the root, every include, and every correlated query. It records each alias's generated SQL name and the catalog fields referenced anywhere in its subtree, so catalog sources add derived columns (such as event and relationship projections) only when needed. A source may also add a join that follows its table wherever the table enters a `FROM`: a relationship's projection joins `derived_value` right after the relationship, so each joined row looks it up once, after the joins before it, whatever join order the statement runs with. A read inside the relationship's own join condition comes before that join and looks the projection up itself.

Correlated aggregates with an identical query set in the same scope are fused into one `CROSS JOIN LATERAL` that computes all their measures once per outer row; selections, ordering, and cursor predicates reference its columns. Aggregates inside join conditions or JSON element operators stay scalar subqueries. Likewise, a scope that reads `first` more than once with an identical query set and ordering selects all its distinct non-JSON values through one `LEFT JOIN LATERAL ... LIMIT 1`; a lone `first`, one inside a join condition, and a JSON-valued one stay scalar subqueries. Reads inside a conditional's branch fuse the same way, so a value the filter, the order and the fields all read is computed and rendered once per row. A lateral that only branches read runs only for rows that take one of them: its query also requires the condition of the outermost conditional around each read (negated for the `else` branch), which PostgreSQL checks once per row before scanning. Those conditions are read outside every branch, so guarded laterals follow the unguarded ones they read. A value read once and only inside a branch stays a scalar subquery in the `CASE`.

A lateral aggregate or `first` runs once per row before PostgreSQL can filter, sort, or limit. When neither the filter nor the order reads one, a rows query first picks the page's root rows in a `ryotqlPage` CTE without it, and the full query runs over only those rows; it matches them by primary key with `IN`, or with `IS NOT DISTINCT FROM` when a key field is nullable, so a row whose key is null stays on its page. That CTE also joins the laterals the guards of its own laterals read.

Inside a fused aggregate with only inner table joins, a reference is hoisted into a materialized CTE evaluated once per statement when its own predicates form a closed date range, or when it does not depend on the outer row and joins another reference on typed JSON casts of its columns. The CTE applies those local predicates and precomputes the cast keys.

A rows query whose root `entity` filters `occursAt` on both sides runs with the written join order, set for that statement. Postgres badly underestimates joins through library memberships and would otherwise start there and visit every row the date range rules out, so such a query should list its joins outward from the dated entity.

A grouped aggregate pages its groups first, as `aggregateGroups`, and left-joins a table only for the
page's groups when the join matches the table by its full primary key on group values or constants,
only groups read its fields, the requested order reads none of those groups, each of them comes
after every other group that breaks ties, and at least one other group remains. Every row of a group matches the same row, so groups and
measures are unchanged, and the other groups already order every group alone, so those groups break
no ties and carry no cursor values. A ranking that groups rollup rows by an entity dimension, shows
the entity's name and orders by a measure and the entity ID reads only its page's entities.

Catalog sources return their `from` fragment plus named CTEs; the executor owns CTE names, merges them for the whole statement, and emits one `WITH` clause. A cast of a JSON object path to text, number, or boolean is one silent `jsonb_path_query_first` call, and a cast of a subquery operand evaluates the subquery once. A `localDate` always renders a valid date or null, so casting it to a date skips the validity check, and one that reads no row, such as the reporting day, is a scalar subquery computed once per statement instead of once per filtered row. A date literal written as `YYYY-MM-DD` or as a UTC `toISOString` instant, such as a bound `date` parameter or `now`, also skips the check; any other text keeps it.

## Limits

| Boundary                               |       Limit |
| -------------------------------------- | ----------: |
| Named queries per document             |          10 |
| Joins per named query                  |           8 |
| Root rows / include rows               | 1,000 / 100 |
| Grouped aggregate rows                 |       1,000 |
| Include depth / correlated query depth |       3 / 3 |
| Transaction-local statement timeout    |  30 seconds |

Every application connection opens with `TimeZone = UTC` and `jit = off` (`platform/db/postgres.ts`). Dates compare as UTC instants: a date literal or `castDate(localDate(...))` resolves through the session zone, and stored reporting days such as `rollup.day` are UTC midnight, so a server whose default zone is not UTC would otherwise shift every period. Generated statements are large enough that JIT compiling them costs far more than it saves, and the compiled code can exhaust a memory-limited PostgreSQL. Each read transaction also plans every statement with its parameters (`plan_cache_mode = force_custom_plan`): the client prepares each statement on its connection, and the generic plan PostgreSQL would otherwise switch to after five executions cannot see values such as the requested states, the reporting day or the user, so on large libraries it can be orders of magnitude slower than planning the statement each time.

Agent scripts use the authenticated user's `plugin` audience and access class through the shared
agent registry query port.

Assistant history binds `assistantConversation`, `assistantMessage`, `assistantTurn`,
`assistantToolCall` and `assistantInbox` directly to their owner-scoped physical tables. All five
are kernel-only;
plugin-audience queries cannot read them. The provider override and encrypted key have no logical
or physical catalog binding.
