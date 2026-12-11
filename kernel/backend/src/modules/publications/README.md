# Publications

A publication binds the kernel publication page or a route of one of the owner's ready system or
private plugins (`{kind: "plugin-route", scope, packageId, path}`) to owner arguments and a `live` or
`snapshot` mode. Republishing atomically replaces its definition, presentation and snapshot and
increments the revision. Plugin-route references have no foreign key: a plugin that is missing or not
ready for the owner, or a path none of its client routes registers, reports `page-unavailable` (the
shared web page); the plugin's not-found page is never published.

Live visits follow a plugin route's active revision. Visitors send only a declared query name and
values;
the server chooses the document and runs under the owner's standard, plugin-audience authority in a
read-only transaction. `PublicationDefinition.visitorParameters` lists the parameters visitors may
change; owner `arguments` supply every other value and act as defaults for visitor parameters.
Visitor values for any other parameter must equal the owner's value or the request fails as
`invalid-query`, so owner values are never silently replaced. `bindPublicationArguments` in
`@ryot-io/contract` validates definitions for publishing, backups and the owner form: visitor
parameters must be declared, snapshots have none, and every other required parameter needs an owner
value or default. The kernel page's visitor parameters (`search` and `entityId` in live mode) come
from its recipe. The kernel page builds `items`, `count`, `item` and `linked` from the
canonical encoded `sourceEntity` reference and plugin-declared `entity` presentation sources.
The shared RyotQL executor resolves complete sources; declarations that read private columns or
related rows in entity scope fail plugin validation. Public cards omit the owner's events and
other user data. Both relationship endpoints remain inside the bound selection. Unset item
IDs produce empty item and linked results. No anonymous endpoint accepts query documents.

A plugin route's document holds the published revision's visitor-runnable document queries, each
query keyed by the `[manifestQuery, query]` tuple so dotted names stay unambiguous; its runnable
script queries resolve to script sources pinned to that revision. A manifest query is
visitor-runnable when it resolves, a document query declares no controls, it binds the owner
arguments and visitor parameters it declares against its own parameters and rules, and it declares
no parameter that an earlier runnable query (in name order) declares differently, because owner
arguments share one namespace. Both kinds follow the same rule. A query that fails these checks,
such as one a new revision adds, leaves the others runnable. Bindings validate against the runnable
queries' parameters. A plugin that declares queries of which none is runnable is
`source-unavailable`. Visitors name one manifest query; live visits run all of its queries, or its
script, and return them under their own names, so authors keep using `client.data.queryDeclared`.
A script query runs through `RyotQLService.executeForVisitor` inside the session's read permit as a
`publication-visitor` execution: on the background lane, limited to the composed plugin set, with
the owner's settings, preferences and language, plugin config without its secret values, no
integrations and no writes. The ten-second publication limit covers the whole run. Its reads go
through the same engine under that plugin set and may name only inline documents and the declared
document queries of the composed plugins; saved views, drafts and other plugins' queries are
`source-unavailable`, and documents binding an entity-source parameter are `invalid-query`. Queries that are not runnable are refused like undeclared names, and visitor
requests never name inline documents or any other plugin's queries, including dependencies'.

## Snapshots

Snapshot publication captures every declared query's first result page with bound/default arguments
and one execution clock: the document queries read one database snapshot, and each script query's
script then runs once, at that clock, reading in its own transactions. A plugin route captures its
runnable queries once, and visitors read one manifest query's results from them. Missing required
arguments fail capture. The whole snapshot result fits the `publication` byte budget: the document's
unpaged results fit first, then every pageable result, document and script alike, is cut to an even
share of the rest (`RyotQLService.captureDeclared`). Size fails capture with `source-unavailable`
only when a single row or an unpaged result cannot fit (`row-too-large`) or an unpaged grouped
aggregate returns too many groups (`too-many-groups`). Failed capture leaves the previous
publication intact. Snapshot reads never
execute a query or fall back to live data, and reject changed arguments, filters, sorts or pagination.
Refresh is a republish. The captured composition freezes the published plugin's and every
dependency's revision, exports and artifact identity, kernel renderer code, and runtime entries with
the results until refresh. Capture persists image-owned artifacts alongside the already durable plugin
artifacts. Capture runs before the owner's write; owner writes, retaining a snapshot's composition
artifacts with storing the publication, run in one repeatable-read transaction under the owner's
write lock and are retried on a serialization failure, which concurrent first persistence of a
shared artifact or composition raises. Captured code is never rebuilt. Within a
major the captured SDK runtime keeps working with the current host, because it ignores host fields
and message types it does not know. Across a major the bridge handshake would fail, so
`PublicationRuntime.resolve` refuses a snapshot whose captured composition records other client
versions than the running ones with `snapshot-needs-refresh`: visitors get that unavailable code
instead of a frame, and the owner's status shows it next to the refresh action. Refresh captures it
again with current code.

`publication.definition` stores `PublicationDefinition`. `publication.snapshot` stores
`PublicationSnapshot` from `model.ts`: `{document, arguments, settings, result, composition}`.
`result` is the complete `RyotQLResponse` with capture clock and all query results. Backups must
export every captured composition artifact and its metadata as well as these fields, remap plugin,
source and result asset references, and restore them without compilation. Restore recomputes plugin
and kernel renderer artifact hashes from their contents, and refuses a plugin-route composition that
omits the published package or composes a private plugin outside its dependencies as the archived
revisions declare them. Links and sessions are
never portable.

## Code And Assets

Visitor composition uses the ordinary page graph, import checks, dependency closure and capability
pipeline. Kernel publications admit only system plugins, including system artifacts that require
private capability URLs. A plugin route is composed with the `plugin-route` application from system plugins plus the owner's
private plugins in the published plugin's dependency closure. Visitor queries and captures run with
the composed plugin set, so they read only kernel rows and rows those plugins own. The owner's other
private plugins contribute no code, presentations or data. Snapshot visits assemble the
captured graph with the ordinary composition machinery; dependency updates or removed exports never replace captured code.
Each captured plugin must still be a ready installation of the same package for the owner, and a
captured private plugin must be in the dependency closure the captured published plugin declares, so
unavailable dependencies report `dependency-unavailable`, and an unavailable published plugin
`page-unavailable`, until eligibility returns or the snapshot is refreshed.
The visitor page carries the message catalogs of the composition's plugins at their composed
revisions, the active ones live and the captured ones in a snapshot, and no other plugin's.
Artifact grants are scoped to the visitor session and publication revision;
file delivery rechecks session/link expiry, revocation, owner disablement and the instance switch.

Managed assets are authorized only after they occur in a successful live result, with grants scoped
to the visitor session and publication revision, or directly from stored snapshot results. Guessed
locators are refused. Generic managed-asset retention scans publication snapshots, so removing a
source reference does not collect an asset still present in frozen results.

Kernel visitor settings carry `{mode, itemCount?, ownerName, description, browser, itemDetails}`.
`browser` and safe item-detail descriptors come from the canonical kernel publication recipe.
The publication presentation carries `mode`, as do context settings.
Plugin routes receive the `plugin` renderer with the export and route parameters of the published path.

## Links, Sessions And Limits

The instance switch disables publishing and every visit without deleting publications. Link secrets
are shown once and stored as SHA-256 hashes. URL fragments keep secrets out of request logs and
referrers. A link exchange creates a one-hour hashed-token session, bounded by link expiry. Owner
previews are linkless visitor sessions. Every HTTP request rechecks publication/link revocation,
expiry and owner disablement. Requests never establish `CurrentUser`.

Exchanges permit ten attempts per visitor address per minute, resolved through the authentication
module's trusted address handling. Sessions allow six concurrent reads. Query statements time out
after ten seconds; live and captured pages are cut to the `publication` byte budget.

Presentation data and its execution context are included in the snapshot response. Projection
revisions come from the captured client composition, so data and presentation code use the same
plugin revision. Entity cards do not execute fallback queries. Republish to recapture data after
changing a plugin's presentation contract.
