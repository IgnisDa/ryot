# Client Plugin Contract

`@ryot-io/plugin-client-contract` owns schemas shared by plugin clients, the kernel, compiler, archive
tooling, and artifact persistence: bridge messages, artifact format and metadata, source file policy,
and shared capability payloads. Runtime-only policy stays with its runtime. Bridge payloads are
structured-clone values rather than JSON, so the upload source crosses the port as a `Blob`.

Artifact metadata includes content hash, artifact format, client API version, compiler version, and
bridge version. The iframe sends a fixed window-level marker and offers a port. Its first port
message proves the document nonce and composition identity. The host then sends init on the port.
Bridge init establishes a runtime identity from a random bridge session ID and the
composition hash and version metadata. Ready repeats it, and the kernel accepts only an exact match.
The iframe reports metadata embedded in the composition document rather than treating echoed kernel
input as proof. Init also carries `locale`, `dir` and `catalogs`: the registered
`{ namespace, locale, catalog }` entries for the locale's fallback chain. A plugin or page document
receives the kernel namespace plus its plugin contributors' namespaces. A kernel renderer document
receives every namespace, because it renders served names from any installed plugin.
`pendingNamespaces` lists the plugin namespaces whose catalogs are still loading, so the document
renders their missing messages as loading rather than unavailable.
The host posts `PluginBridgeLocale` (`type: "locale"`, the same fields) whenever the locale or its
catalogs change, latching a pre-ready change like theme. A `header` publication's title is also `DisplayText`; the host renders a message only from a
namespace the document receives catalogs for. Page context view names are `DisplayText`:
a stamped `Message` for declared views or a user-authored string. Document replacement and retained-frame policy belong to the
[kernel host](../../kernel/client/README.md#ownership-and-isolation).

Within a major version the bridge changes only additively, and a runtime must keep working with a
newer host, because a snapshot publication keeps the SDK runtime it was captured with. The runtime
therefore decodes everything the host sends it (init, host messages and the results they carry, the
embedded composition metadata and descriptor) with `onExcessProperty: "ignore"`, which `strictStruct`
honours, and ignores host messages whose `type` it does not know; fields it knows are still
validated, and a malformed one still fails the session. Adding a field to a host message, a field
anywhere inside the page context or descriptor, or a new host message type is therefore always safe
within a major. Adding a variant to an existing union, or tightening a field, is not. The host and
the server stay strict: they decode runtime messages and requests with the plain schemas. The four
client versions in init and ready change only across a major; the server refuses to serve a snapshot
captured with other versions (see the publications README) instead of letting the handshake fail.

Internal modules split the package: `src/source-policy.ts` (file extensions, content types, source
predicates), `src/navigation.ts` (page targets and context, locations, navigation targets, shortcuts),
`src/bridge/lifecycle.ts` (init, document, theme, locale, viewport, header, screen, entity picker,
overlay, and close messages), `src/bridge/capabilities.ts` (operation, collection, calendar source visibility, asset, upload,
device storage, RyotQL, entity-watch, and external-link payloads), `src/bridge/background-submissions.ts`
(background operation requests, acceptance, settlement, and shared limits), and
`src/bridge/messages.ts` (the client and host message unions). `src/index.ts` only aggregates them.

`src/artifact.ts` defines artifact schemas, exact-byte file copies, and the single metadata hash
calculation used by the compiler, ingestion, and server assembly. A plugin artifact's hash includes
its package ID and client declaration hash, sorted resolved imports, and sorted file names, MIME
types, and byte hashes, but no version: the Ryot release its manifest records is the only thing that
decides whether a server runs it. Kernel and page artifacts are compiled by the server, so they include
their name and the client versions instead of a package. The package entry point exports these
definitions for callers. `PageClientArtifact` adds `kind: "page"` and `pageDeclarationHash` to the
generic artifact metadata. The page hash covers those fields, name, versions, sorted resolved imports
and every output byte and MIME type. `PageClientDeclaration` and `pageDeclarationHash` define portable compiler identity from the entry
and scoped package dependencies. Queries, page IDs, installation IDs, ownership and grants are
runtime metadata and do not participate, so backup restore can remap them without recompiling. Page artifacts have their own strict byte and base64 codecs and belong
to the `ClientArtifact` union.

The client artifact format, client API, compiler, and bridge protocol remain version 1. They
identify server-compiled artifacts, compositions and the bridge; plugin artifacts carry none. There
are no compatibility adapters for earlier development builds.

`ClientPageTarget` covers saved-view slugs, explicit plugin routes, entities, and publications. Its page context
carries renderer identity, settings, optional named data sources, and route parameters. Authenticated
HTTP preparation returns no capability; the authenticated document request issues private artifact
grants inside the `srcdoc` document. No grant crosses the bridge in page context.

Archive validation checks integrity/compatibility, not executable provenance. Static file grants and
visibility belong to [artifact delivery](../../kernel/backend/src/modules/pages/bundles/README.md),
not bridge page context.

Entity interest uses strict state messages with at most 500 selected IDs: plugins send foreground and
visible IDs, and the kernel sends entity ID plus `populated` or `translated`. These messages have no
request IDs, acknowledgements, tickets, credentials, user identity, or server fields. The shared
declaration schema is uncapped; runtimes own aggregation and bounded selection.

The complete public `RyotClientErrorReason` set is `RyotClientPlainErrorReason` (`transport`,
`operation-failed`, `entitlement-required`, `page-write-access-required`, `malformed-result`,
`link-open-failed`, `activation-required`, `disposed`, `protocol`, `asset-failed`,
`collection-failed`, `collection-stale`, `entity-save-failed`, `query-failed`, `invalid-input`,
`unsupported-capability`, `invalid-request`, and `quota`) plus `operation-rejected` and
`changes-conflict`, the two that carry detail; host screen results fail only with plain reasons.
`mayHaveApplied(reason)` answers whether a request that failed for that client or background
submission reason may still have been applied (`transport`, `protocol`, `disposed`,
`malformed-result`), so only a retry settles it.

A successful `operation-result` carries the operation's `value` and `committed`, the kernel's
`CommittedChanges` for the changes the operation returned (empty `events` when nothing was
committed). `pluginOperationFailures(fields, plainReason)` defines the failure variants that
`operation-result`, `PluginOperationOutcome` and `background-operation-settled` share. Their plain
reasons are `PluginOperationPlainFailureReason`. `operation-result` failures carry `transport`, `operation-failed`, `changes-conflict`
with its `CommitConflictCode` as `conflict` (the kernel's commit of the operation's changes found a
stale baseline or refused changed user data), or `malformed-result`, or
`operation-rejected` with the operation's `message`. `operation-failed` is a declared platform
failure with no user-facing text; `operation-rejected` is a deterministic refusal whose message may
be shown to the user, and retrying the same input cannot succeed. The kernel reports a write refused
by demo protection as `operation-rejected` with its own message.

`background-operation-request` carries the same package, operation slug, and JSON input as
`operation-request`, plus a required idempotency key (non-empty, at most 128 characters) and a
`label`: a local message from the plugin's own catalog, which the host stamps with the plugin's
namespace and renders in the tray. It never carries a content hash, action, URL, or icon. The reply
`background-operation-accepted` returns a kernel `submissionId` or fails with `transport`,
`operation-failed`, or `malformed-result`. Later, `background-operation-settled` reports that
submission's outcome: `succeeded` or `failed` with `transport`, `operation-failed`,
`malformed-result`, `app-updated`, `operation-rejected` plus its message, or `changes-conflict` plus
its `CommitConflictCode`. It never carries the
operation result. `BACKGROUND_SUBMISSION_LIMITS` (8 in flight per kernel service, 4 per bridge
session, 20 tray entries) is shared so both peers agree on the bounds; the kernel enforces them.
Tray behavior belongs to the [kernel host](../../kernel/client/README.md#background-submissions).

`entity-editor-save-request` carries an `EntityEditorSaveRequest` (submission, idempotency key, and
UTC `submittedAt`). Its result returns the editor output or fails with `invalid-request` (schema owner
is not a plugin contributor of the document), `entity-save-failed` (declared server refusal),
`malformed-result`, or `transport`. Both runtimes check the contributor rule; the kernel endpoint
remains the authority for editor declarations.

`device-storage-request` carries local plugin ID, bounded key, and get/set/remove action; only set
carries JSON value. Result success returns the value or null (always null for set/remove); failures
use `invalid-request`, `quota`, or `transport`. `DEVICE_STORAGE_KEY_MAX_LENGTH` is wire policy;
`DEVICE_STORAGE_VALUE_MAX_BYTES` and `DEVICE_STORAGE_PLUGIN_MAX_BYTES` are host policy. Scope,
persistence, and hook behavior belong to the
[SDK device storage API](../plugin-client-sdk/README.md#capabilities).

`user-settings-request` carries only a local plugin ID, never an installation or user. Result success
returns the settings record; failures use `invalid-request` or `transport`. Installation resolution
and defaults belong to the kernel host; hook behavior belongs to the
[SDK user settings API](../plugin-client-sdk/README.md#capabilities).

`account-request` carries no plugin, installation, or user. Result success returns the
`PluginAccount`: its `PluginUserPreferences` (reporting `timeZone`, resolved `weekStart`, and
`ratingScale`) and the instance `entitlements`. Failures use `invalid-request` or `transport`.

`enrichment-request` carries the `RequestEntityEnrichmentBody` fields and an entity ID. Its action
selects a refresh or retry. Result success returns `enrichmentRequestId`, the durable request ID, or
`null`; failures use `invalid-request` (the plugin does not contribute to
the document, or the kernel refused the request) or `transport`. Both runtimes check the contributor
rule; the kernel endpoint also requires the plugin to own the entity's schema.

`calendar-source-visibility-request` carries the `SetCalendarSourceVisibilityBody` (local plugin ID,
source slug, hidden flag). Its result is bare success or `invalid-request` (the document is not the
kernel calendar, or the source is not effective for the user), `malformed-result`, or `transport`.
The kernel host accepts it only from the kernel saved view whose renderer is the calendar; that gate
limits which document may ask, not what a request may change. The server endpoint scopes the write
to the signed-in user's effective sources.

Reserved kernel shortcuts are semantic bridge messages, not public `RyotClient` capabilities. Raw
keyboard events never cross the boundary. Page shortcuts are declarative and two-way: a document
registers modifier-free keys from `PAGE_SHORTCUT_KEYS` upward, and the kernel sends a press message
back down. Both realms register the same keys, so whichever document holds focus sees the press.

This package derives specialized fields from generic HTTP-contract schemas such as entity IDs, JSON,
RyotQL documents, and asset locators. The dependency remains one-way: `@ryot-io/contract` must not
import this package.

RyotQL messages select `action: "execute" | "describe" | "page-execute" | "page-describe"`. Execute carries a
`PluginExecutionRequest`; describe carries a `PluginDescribeRequest` with its source and optional
arguments. Inline documents carry the requesting code's parameter text unstamped; the host stamps it
with the document's plugin namespace, or the kernel namespace for kernel renderer documents. Runtime paging,
filter, and sort values remain outside the authored document. The shared cancellation message
interrupts either action. Page-context data sources are authored definitions; binding belongs to
the server execution boundary. Publication frames use `page-execute` and `page-describe` with a
query name and runtime values only, without documents or page IDs. The host admits those actions
only for its prepared publication context and routes them under the visitor session. Both use the
same request correlation, result validation and cancellation as other RyotQL reads.

Page renderers carry `PageFrameAuthority` for the entire iframe, including imported contributors.
`pageQuerySource` derives a named published source or the exact compiled-preview source from that
context and its page contributor. The host binds and checks sources against its prepared context;
client-provided context never grants authority. Both execute and describe obey this restriction.

`page-write-access-required` is a public client error and a failure reason for operations, background
admission and settlement, uploads, collections, entity saves and enrichment. The server enforces it on
every write from a page frame; draft frames are always read-only, regardless of their grant flag.
