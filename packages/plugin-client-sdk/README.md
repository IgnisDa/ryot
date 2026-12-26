# Client SDK

The client SDK provides environment-neutral application APIs for kernel and plugin callers. The
shared client runtime (`packages/plugin-build/src/client/runtime.ts`) supplies its implementation.

## Bridge Bootstrap

Bootstrap validates the embedded composition metadata and frame nonce, creates a channel, and
offers one port to the parent. It sends proof on the channel before receiving init and checks
init/ready identity against the embedded metadata. Wire details belong to the
[bridge contract](../plugin-client-contract/README.md).
Production bootstraps construct a live SDK runtime per page. Tests use `createTestRyotClock().bootstrap`
when mounting a page against that harness's clock; each page owns and disposes its SDK runtime,
including its schedule scope, while the harness owns the clock. Concurrent harnesses are independent.

Everything the runtime receives from the host goes through `decodeFromHost` in `src/bridge/receive.ts`:
init, host messages and the capability results they carry, and the embedded composition metadata and
descriptor. It ignores fields the runtime does not know, and the session ignores host message types it
does not know, so a runtime keeps working with a newer host of the same major (see the
[bridge contract](../plugin-client-contract/README.md)). Requests the plugin itself passes in stay
strictly decoded.

The generated entry calls `bootstrapComposition` from `./bootstrap`, which is not importable by plugin
source. It reads the embedded descriptor, parses it as JSON, and decodes it with the contract
descriptor schema before dynamically importing the selected modules and calling the page or plugin
bootstrap; each failure stage has its own error.

The port carries no bearer token, server URL, or user identity. Authenticated page context carries
nonsecret contributor package, local plugin, revision, and installation identities.
`usePluginIdentity(packageId)` and the non-React `client.pluginIdentity(packageId)` accessor return
the exact `{ kind: "local", pluginId }` binding from that same contributor set. Missing or ambiguous
membership fails; neither accessor supplies an ambient page-wide `self` owner.
Reserved `Mod+J` and `Mod+K` shortcuts are forwarded as semantic kernel messages,
using the active document’s overlay shortcut scope. While a plugin overlay owns that scope,
reserved shortcuts stay in the document.

`usePageShortcut` binds a modifier-free key in this document and registers it with the kernel, which
binds the same key in its own realm and sends a press message back. Key events never cross the
boundary, so exactly one document sees any press and each realm's overlays suppress only their own
registrations.

## Messages And Locale

Init and every later `locale` message carry the host's full formatting locale, text direction and the catalogs in
that locale's fallback chain: the kernel catalog plus the document's plugin contributors' catalogs
(every catalog for kernel renderer documents). A plugin therefore renders only its own messages,
kernel messages and served messages of those namespaces. The session sets the document's `lang`
and `dir` from each of them and keeps the catalogs in one registry, and bootstrap wraps the
application in `I18nProvider`, so `useT()` from `./react` renders any `Message` and re-renders when
the host changes locale or plugin catalogs reload. Missing messages of the namespaces the host
lists as pending render the neutral `message.loading` text instead of `message.unavailable`.
`useMessages(packageId, messages)` takes the `LocalMessageBuilder` from `@ryot-io/plugin-kit/messages`
and returns a `LocalTextBuilder` that stamps the contributor's resolved plugin namespace before
rendering. It also renders a curated set of kernel `common.*` messages, so plugin catalogs do not
copy them: `common.action.{back,cancel,close,delete,done,refresh,save,try-again}`,
`common.format.metadata`, `common.status.{deleting,loading,saving}` and `common.value.{no,yes}`. The list is
`PLUGIN_COMMON_MESSAGE_KEYS` in `@ryot-io/contract/modules/plugins/common-messages`; plugin
catalogs must not define these keys, and `ryot plugin messages`, `ryot plugin build` and
installation reject catalogs that do. `testPluginText(pluginId, catalogMessage, catalog)` from `./testing` renders
the same way outside React, for plugin unit tests. `useLocalMessage(packageId)` renders a `LocalMessage` (its schema is exported from the
package root) that the plugin's own backend returned, such as an operation outcome, or that its
client carries in an error, with the same stamping. `useDisplayText()` renders a `DisplayText`,
passing user-authored strings through. `useRichText(builder)` renders a namespaced builder's
messages, such as kernel renderers' `kernelMessage`, with React elements as text argument values,
for emphasis around user data that catalogs cannot mark up.
Names decoded from recipes are messages; render them before sorting or searching.
`useEntitySchemaName()` renders an entity schema's served name from an `{ ownerPluginId,
entitySchemaSlug }` reference, with a neutral kernel fallback while names load or when the schema is
not readable.

`./react` also exports `useFormatters()` and the `Formatters`, `DisplayText` and `Text` types. SDK
component text props accept only `Text`, the value `useT()`, `useMessages()` and `useDisplayText()`
return. Format every
number, date, list and relative time with them, in the active locale. Pure helpers take
`formatters` as a parameter. Entity presentation `prepare` receives `formatters` for the same reason.
Cached formatters keep the time zone they were created in, so zone-sensitive formatting passes an
explicit `timeZone` (`deviceTimeZone()` for the device's).

`joinMetadata(t, parts)` from `./react` separates short, already rendered metadata parts, such as a
year, a runtime and a rating, with the active locale's separator from `common.format.metadata`
(`"2024 · 2h 10m · PG-13"`). Pass the `t` from `useT()`; no parts render as empty text. Use it instead
of a unit list format, which drops the separator in some locales and reads "and" in others, and
instead of joining with `" · "` in code. A sentence with a fixed shape still belongs in a catalog
message.

`TestI18nProvider` from `./testing` renders components outside the bridge with the English kernel
catalog plus optional catalogs. `testFormatters` and `testText(value)` (a literal branded as `Text`
for component props) come from `@ryot-io/kernel-messages/testing`; `testCatalog(namespace, texts)`
builds an English catalog of plain texts, and `mountPluginPage` accepts the same `catalogs`. `testBridgeLocale(catalogs)` returns the
matching init locale fields.

## Capabilities

Capability failures use the canonical `RyotClientError.reason` values in the
[bridge contract](../plugin-client-contract/README.md). Preserve typed reasons; never interpret error
message text.

Asynchronous client capabilities and `RyotClientAdapter` operations return `Effect` with
`RyotClientError` in the failure channel. Plugin code imports `Effect` from
`@ryot-io/plugin-kit/effect`; this package exports only client-only code, and environment-neutral
RyotQL, schemas and messages also come from `@ryot-io/plugin-kit`. Interruption cancels an in-flight RyotQL or asset request over its existing
bridge cancel message. Other capability requests have no per-request cancel message; interruption
still removes their local pending completion.
React query/mutation definitions return Effects that Atom runs directly;
`mutateEffect` composes mutations as Effects.

`operations.invoke({ contract, input })` encodes the input and decodes the output with the
shared operation contract. If encoding fails, the call returns `invalid-input`.
`operations.invokeCommitted` resolves `{ output, committed }`, where `committed` is the kernel's
`CommittedChanges` (exported from the package root) for the changes the
operation returned: the root `entityId` when one was written and each written event's `eventId` by
`itemIdentity`, with an empty `events` array when nothing was committed. An operation whose changes
hit a stale baseline fails with a `ChangesConflict`, a `RyotClientError` whose reason is
`changes-conflict` and whose required `conflict` names the `CommitConflictCode`; reload the data and
let the person resubmit. `isChangesConflict(error)` from the package root recognizes it.
A successful operation runs `mutationCompleted.refresh` before it resolves: every active query and
`usePageRefresh` handler on the page reloads, a query waits out a request already in flight first,
and the operation resolves after those reloads, so the next render reads its own write.
`refreshOnSuccess: false` skips that for writes whose caller runs `mutationCompleted.refresh` itself
once later steps such as navigation finish. Operations write or call another service; screens read through queries, except reads that need an
outside service.
An operation that refuses the request fails with an `OperationRejected`, a `RyotClientError` whose
reason is `operation-rejected` and whose required `rejection` carries the operation's explanation as
a message; resubmitting the same input cannot succeed. `isOperationRejected(error)` recognizes it.
A plain `RyotClientError` cannot carry either reason. `formatError(t, error, fallback?)` (`/react`)
renders any client error: the rejection message of a refusal, else `fallback` (rendered text or a
message), else a kernel default.
Retryable writes may pass an `idempotencyKey`. Retain the same key and exact immutable input across
retries; the server replays the recorded result and rejects reuse of the key with different input.
Each bridge attempt has its own transport `requestId`; it is not a write identity.

`readAllPages(read, { maxItems? })` and `nextPageCursor` come from `@ryot-io/plugin-kit/ryotql`.
`readAllPages` pages a cursor-paginated read to exhaustion by `hasMore`, never page length, and
returns `{ items, hasMore }`. It fails with `PaginationError` on a stale page or a missing or
repeated cursor. With `maxItems`, it stops once it holds that many items and reports `hasMore: true`
when rows remain beyond them.
`useAssetUrl(asset)` resolves a managed asset through the nearest `ManagedAssetProvider` and returns a
remote asset's URL directly.

`uploads` is one capability on every adapter that hides intent creation, byte transfer, and
completion. `uploadTemporary({ source, fileName, contentType })` returns a `TemporaryUploadToken`;
`uploadPermanent` with the same request shape returns a `ManagedAssetLocator`. Plugins never delete
permanent uploads; the server collects assets that no saved record references. Bridge payloads are
structured-clone values, so file uploads send a `Blob` or `File` with a file name and content type.
The host keeps the intent, upload URL, headers, and credential. A non-`Blob` source fails with
`invalid-input`. There is no cancellation; disposal aborts an in-flight request.

`deviceStorage.get(pluginId, key)`, `deviceStorage.set(pluginId, key, value)`, and
`deviceStorage.remove(pluginId, key)` keep JSON values on this device through the kernel, because the
plugin iframe has no `localStorage`. Values are scoped to the server, user, plugin, and key, are
never synchronized, and are cleared when that user signs out or the device changes server. Keys are
1 to 128 characters; a malformed key fails locally with `invalid-input`. The kernel rejects a value
over 64 KiB of UTF-8 JSON, or an ID that is not a plugin contributing to the frame, with
`invalid-request`. It answers `quota` when a write would take the plugin's keys and values for that
server and user past 1 MiB, or when the browser store is full. Writes from several tabs at once can
pass the bound by one value. Draft preview frames use the same
values as the active plugin. Plugins in
one frame share a realm and cannot be isolated from each other, so the ID check is only against the
frame's own contributors. Device keys encode `[server, user, pluginId, key]` as a canonical tuple.
`useDeviceStorage({ pluginId, key, schema })` holds per-device preferences, not a data cache. It
reads once per local ID and key and treats an undecodable or unreadable value as `null`. Its `set`
and `remove` return nothing: each updates `value` at once and persists on a forked Effect. A write
the kernel refuses restores the value it replaced and sets `error` to the `RyotClientError`; a value
the schema cannot encode is not written and sets `error` with `invalid-input`. The next write clears
`error`. `createTestDeviceStorage` from `./testing` supplies a Map-backed adapter capability.

`userSettings(pluginId)` reads the current user's settings for that plugin's own installation, with
schema defaults applied; a plugin without an installation or settings schema reads `{}`. The ID must
be a plugin contributing to the frame, as for storage, and the kernel answers `invalid-request`
otherwise or after the frame's server or user changes. `usePluginUserSettings(pluginId)` is a query
keyed by local ID that refreshes after mutations, so an operation that returns a settings patch
is reflected on the next page refresh. Writes go through backend operations; the client is read-only.

`client.userPreferences` (an Effect) and `useUserPreferences()` read only the account's reporting
`timeZone`, resolved `weekStart` (0 is Sunday), and `ratingScale`. This narrow authenticated
capability is available to renderers and plugins without a plugin ID and refreshes after preference
mutations. It exposes no user profile data. Pass `ratingScale` to the UI SDK's `RatingInput`, `RatingValue`, and `ReviewComposer`;
ratings are always stored 0–100. `PreferencesGate` wraps `useUserPreferences()` in `QueryStatus`
with retry and renders its children with the loaded preferences. Use it for any UI that needs the
rating scale, time zone, or week start instead of reading `data?.…` with a fallback, so a load
failure shows a retry state rather than a blank or defaulted screen.
Compiled client sources import the canonical reporting definitions from
`@ryot-io/plugin-client-sdk/plugin`: the `ReportingSelection` schema and its parts, URL encoding
(`reportingSearchParams`, `parseReportingSearch`, `analyticsSectionKey`) with the labelled
`reportingRangeOptions`, and execution helpers.
`reportingExecution(selection, { now, timeZone, weekStart })` resolves half-open local-calendar
boundaries and pins the resolved period as a custom `selection`.
`resolveReportingSelection` coarsens grouping so every bounded period stays within
`REPORTING_BUCKET_LIMIT` buckets, and all-time groups by year. `calendarBuckets` lays out every
bucket of a period (or of the data's extent for all time) with its points, so charts never page or
truncate buckets; `calendarDayTotals` sums points into every local day for calendar heatmaps. `selectionForPeriod` and `usePeriodCaption()` (readable ranges such as
`Oct 2 – 31, 2026` in the active locale; `periodCaption(t, formatters, period)` outside React) are
the shared reporting vocabulary; figures, units, and period-over-period changes format through
the UI SDK's metric helpers.

Reporting queries come from `@ryot-io/plugin-client-sdk/react`. Their read callbacks use `query`
with a recipe, stable arguments, page options, and a projection receiving decoded data and resolved
reporting metadata. `client.data.queryWithExecution` requires the response's execution clock and
account time zone; missing metadata fails the query. No display period uses the client clock.
`createReportedQuery` returns `Reported<Data>` with resolved display metadata and a pinned custom
`selection` for drills. `createComparedQuery` reads both sides with the stable selection and resolves each
side from its own execution metadata. `createConsistencyQuery` preserves the requested selection for
execution. Authors bind `consistency: true`; the server forces daily grouping, disables comparison,
and clips to `REPORTING_BUCKET_LIMIT` civil days ending at the selected period end (or server-local
today for all time). Display metadata uses the same execution context and reports `clipped`.
`createReportedPageQuery` reads one cursor page; `useReportedPages` preserves `requestedSelection`
in continuation arguments so cursor identity stays stable, while every page carries its actual
execution metadata. All are `cancelOnUnmount`.

Recoverable drafts use the device storage capability directly, not `useDeviceStorage`: missing values are
`null`, while inaccessible or malformed stored JSON fails without removing the original value.
Register an Effect with `persistence.registerFlush` to make navigation and document replacement wait
for durable input. A failed flush keeps the document open; remove the registration on disposal.

`device` accepts plugin-scoped `schedule`, `cancel`, `allow-exact-alerts`, `awake`, and
`return-shortcut` actions. Declare the corresponding `client.capabilities` in the manifest. The host
identifies the caller from the prepared frame, including for `haptic` and `export-file`. A device or
Live Activity call can return `denied` when access is refused or `unsupported` when the feature is
unavailable. Continue without the feature in either case. Keep timer deadlines in the draft,
tolerate ordinary screen sleep, and avoid retrying a denied request on each edit. Scheduling takes
one key, UTC deadline, bounded title/body, semantic navigation target, and audible flag. It reports
`scheduled`, `inexact`, `denied`, or `unsupported`; cancellation removes pending and delivered
alerts. An `inexact` result with `canAllowExact` means the person can allow exact alerts: call
`allow-exact-alerts` when they ask, which returns `done` or `denied` once they leave system
settings, then schedule the pending alerts again. It needs the `scheduled-alerts` capability. Native
IDs and authenticated scope never cross the bridge. Awake demand and haptics apply only to active
foreground pages. Return shortcuts persist only a label and navigation target. Haptics use `kind:
"impact"` for pickup and `kind: "selection"` for reorder drops. Scheduled alerts own their
completion sound; callers must not duplicate it with application audio when scheduling reports
`scheduled` or `inexact`. Muting uses a silent alert instead.

`collections.reorderMembership` moves a member before/after an anchor or to the collection's start/end.
Submit its loaded order revision and one immutable idempotency key/time. Transport retries retain that
submission; `collection-stale` requires reloading the collection before a new move. The server includes the order revision in collection source cursor identity, so stale pages fail after reordering.

`client.iosLiveActivities` provides `availability`, `start`, `update`, `end`, and `list` Effects. Every
request includes `pluginId`; `start` and `update` also require a key and complete content, while
`update` never creates an activity. `end` accepts optional final content and `dismissalSeconds` from
0 to 30. `list` is scoped to that plugin. Starting requires the calling plugin frame to be active in
the foreground. Ryot keeps Live Activities disabled on iOS pending approval. Android and web are unsupported.

Content requires a title, status, primary value, icon, tone, and metrics array (up to two label/value
pairs). Values can be text, duration, elapsed time from an ISO timestamp, or a countdown with ISO
start and deadline timestamps. Optional fields are detail, secondary value, progress from 0 to 1, and
staleness date/message. Content is limited to 3072 UTF-8 bytes; the native host also checks that the
combined attributes and content remain below 4096 bytes.

`assets.resolve` accepts 1 to 64 managed local or S3 locators and returns signed URLs with expiry.
Remote images do not use it. `AssetArtWell` resolves a locator through the nearest provider and
renders it with the shared artwork component. `ManagedAssetProvider` owns stable sorting, deduplication, batches of at
most 64, retained URLs during refresh, and renewal before the earliest expiry. Nested providers
reuse the locators registered by their ancestors. Disposing a bridge session aborts pending resolution, but
an issued URL remains valid until expiry.

Browser uploads to S3 require bucket CORS rules that allow `PUT` with `Content-Type` and enabled tracing
headers from the application's origin. Signed downloads used by browser code also need the appropriate `GET` and
`HEAD` rules. Configure these on the bucket; the SDK does not change storage policies.

`screens.editCollection({ collectionId? })` opens the kernel collection editor (create when no ID is
given; edit, field changes, and delete behind a kernel confirmation otherwise) and returns
`{ kind: "saved", collectionId }`, `{ kind: "deleted" }`, or `{ kind: "cancelled" }`.
`screens.addToCollection({ entityId, collectionId? })` opens the kernel collection picker, which can
create a collection inline, or, with a `collectionId`, that membership's details. Membership changes
return to the list; closing reports the last change as `{ kind: "saved" }` or `{ kind: "removed" }`,
or `{ kind: "cancelled" }` when unchanged. Both screens refresh the page before returning a
non-cancelled outcome. Both accept IDs only;
collection update and delete are not otherwise exposed to plugins.

`screens.manageCollectionReviews({ collectionId })` opens the host's dated collection review list
and create/edit/delete controls. It returns `changed` after a successful mutation, otherwise
`cancelled`, and refreshes client queries on change. Reviews have no visibility setting.

`screens.changeCollectionMembers(request)` changes many memberships at once. `{ kind: "add",
entityIds }` opens the collection picker, collects the chosen collection's membership fields once
for every item, and adds items that are not already members. `{ kind: "remove", collectionId,
entityIds }` confirms and removes those memberships. `{ kind: "fill", collectionId }` first lets the
person choose several of their own items to add. All show progress and failures, and return
`changed` when any membership changed, otherwise `cancelled`; `changed` refreshes the page first.

`screens.manageReminders({ entityId, parentEntityId? })` opens the host reminder-management screen
for an entity, optionally scoped to a parent entity. It returns `{ kind: "changed" }` or
`{ kind: "cancelled" }`; only `changed` refreshes the page first.

`calendarSources.setVisibility({ pluginId, slug, isHidden })` hides or shows one calendar source for
the current user and refreshes the page on success. Only the kernel calendar renderer is allowed to
call it; other documents receive `invalid-request`.

`screens.pickEntity({ schema, initialQuery?, library?, own? })` opens the kernel entity picker. It
carries an exact `EntitySchemaReference` and returns an Effect with `{ kind: "selected", entityIds }`,
`{ kind: "cancelled" }`, or `{ kind: "create-requested" }`. With a `library` membership the kernel
shows provider search with in-library badges and imports. A membership's
`entryActions` are `{ icon, label, eventSchemaSlug }`, with stamped `Message` labels: the buttons on
each result not yet in the library. Each imports the item and records its event on it, so the event
must belong to the picked schema; `null` only imports. An empty list shows one Add button. Without a membership the picker lists visible entities of the
schema, provider results that are not yet materialized, and a create action. With
`own: { title, excluding }` the picker instead searches only the person's own items under that title.
Library picks navigate to
the schema's catalog-declared `createRoute` when it has one (returning `create-requested`); otherwise,
and always for plain picks, a schema with a manifest `editor` gets an inline name and properties form
that saves through the kernel editor save and returns the created entity as selected; otherwise
creation is not offered. The kernel keeps one picker
open at a time and the page inert while it is open. After a successful import or creation, the host
sends one narrow `page-refresh` signal. Client pages can register their
current source refetch with `usePageRefresh`; successful writes run the same handlers and wait for
them, while `page-refresh` signals and focus changes run them after a 250 ms batching window.
The host also sends `page-refresh`, at most once every few seconds, when the user's derived results
or background-work status change, so computed values and job status converge without polling or
entity interests.

## Queries And Mutations

Query inputs identify cache entries. Rolling queries use stable selections such as range and time
zone, then compute request timestamps from the query context's `schedule.now()` during execution.
Refreshing an existing query retains loaded data with `isFetching: true` and `isPending: false`;
failed refreshes also retain the last successful data. A different input selects a different cache
entry and does not inherit unrelated data. Presentation clocks must not change rolling query keys.

## Pagination

`useRyotInfiniteQuery` composes an existing query with a stable selection, an initial page parameter,
`getPageInput`, and `getNextPageParam`. Pagination parameters are separate from the selection identity.
The hook owns page accumulation and registers one refresh handler; callers do not register another
query refresh for the same collection. Query-declared entity interests cover all loaded pages.

`useRyotInfiniteQuery` also accepts `enabled`; while it is false nothing loads and page refreshes
are no-ops. Disabling preserves loaded pages; changing the selection resets pagination.

`usePagination` provides the same state machine for Effect-returning loaders outside `RyotProvider`,
including token-scoped administration and numbered provider searches. Its optional `enabled` flag
supports explicit search admission. Loaders receive the page parameter and whether a fresh request
is required. `mode: "replace"` supports increasing-limit queries whose responses contain overlapping
prefixes; the default appends independent pages. `paginationItems` deduplicates selected items by
caller-supplied keys, retaining the latest values in first-seen order. Pages that own per-item
assets can instead render `pages` individually to preserve page-local asset ownership.

`isPending` describes initial loading; `isRefreshing` describes replacement of already loaded pages;
`isFetchingNextPage` describes an explicit append. `isFetching` covers all three and may disable
interaction, but must not drive a load-more label. `errorOperation` distinguishes initial, refresh,
and append failures; `retry` repeats the failed operation without discarding successful pages.

Only one operation runs at a time. Duplicate append requests are ignored, and refresh hints during
an active request coalesce into a follow-up refresh. Refresh traverses the loaded depth using newly
returned cursors, publishes the replacement atomically, and never fetches another page beyond that
depth. Increasing-limit refreshes retain their expanded limit. Failures preserve the previous pages
and continuation; identity changes and unmount interrupt old work and reject late results.
`nextPageCursor` and the pagination core reject missing, empty, and repeated continuations instead
of looping. Cursor pages also reject signed stale metadata or changed source revisions before publishing
rows. Visible pages remain available while `stale` blocks continuation and selection; retry reloads
from the initial cursor and clears that state only after a successful replacement. Selection traversal
uses the same validation and fails before returning any mixed-revision IDs. Browsers clear selection
when a successful refresh accepts a new source revision.

## Retryable Submissions

`useRyotSubmission(mutation, { createId })` composes an existing mutation whose input is
`RyotSubmission<Input>` (`submissionId`, `submittedAt`, and `input`). It captures and freezes a structured-cloneable
plain-data input on `submit`, blocks another submission immediately, and retains the same snapshot
and ID (`status: "retained"`) only when the write's outcome is unknown. `retry` resends that snapshot. A `RyotClientError` whose reason
the bridge contract's `mayHaveApplied` accepts (`transport`, `protocol`, `disposed`, or
`malformed-result`), and any other error, leaves the outcome unknown because the request may have
been applied. Every other `RyotClientError` reason is a definite
failure: the write was not applied, so the submission settles `idle` and `error` stays set until
`reset`. Callers show the failure and start a fresh submission instead of retrying the same one;
they do not catch definite failures into success values. `abandon` releases retained work, but
cannot interrupt pending writes or undo committed writes. A successful result settles the submission
`idle`. IDs default to UUIDs;
tests can inject their generator. The submission timestamp uses the SDK clock and is retained
across retries. `submissionInvocation(submission)` spreads into `operations.invoke`: it sends the
submission ID as the idempotency key and adds `submittedAt` and `submissionId` to the operation input.

The helper provides no server durability, automatic retries, or persistence. Use it only where the
owning backend write enforces retry safety and the caller needs the result; other tracking writes
use [background submissions](#background-submissions). Fields, recovery messages, and whether a
retained submission can be abandoned remain caller-owned.

## Background Submissions

`useBackgroundSubmission(definition, { createId })` hands a write to the kernel shell. A definition
from `createRyotBackgroundSubmission` takes the shared operation `contract`, a
`label(input)` for the shell's activity tray (a `LocalMessage` from the plugin's catalog, which
the shell stamps with the plugin's namespace and renders), and `input(submission)`, which builds the operation
input from the frozen `RyotSubmission` snapshot. `submit(input, { onAccepted, onRejected })` freezes
the input, uses the submission ID as the idempotency key, and resolves once the kernel accepts the
request; the shell then owns the attempt, its tray entry, and its Retry, so the caller may close a
dialog or navigate away. `state` moves through `sending`, `accepted` or `rejected`, and `settled`;
`last` is the latest submission's settled outcome while the component stays mounted, for optimistic
rollback in toggles. Settlements never carry the operation result. An operation whose output has
`followUps` lets the tray offer Undo, Change date, a rating or one more action; see
[Follow-ups](../../apps/docs/src/content/docs/plugins/reference/imports-and-ingestion.md#follow-ups). A successful settlement becomes
`settled` only after `mutationCompleted.refresh` reloads the page, so a component that sees it reads
data that includes the write. Tests pass the adapter from
`createTestBackgroundSubmissions` (`./testing`) and deliver settlements with its `settle`.

Use background submission for tracking and other retry-safe writes whose result the flow does not
need to continue. Keep `useRyotSubmission` (or `operations.invoke`) for flows that need the result to
continue, such as wizards, entity-editor creation, and navigation after a save.

## Entity Interest

`ryot.entities.watch({ foreground, visible, assets }, onUpdate)` returns
`{ update(interest), dispose() }`. The callback receives
`{ entityId, reason }`, where `reason` is `populated`, `translated`, or `enrichment-updated`. Progress and failure updates never start a settle highlight. Disposal is idempotent, suppresses later
callbacks, and makes later updates fail with `disposed`. Invalid declarations fail synchronously with
`invalid-input`, a missing adapter fails with `unsupported-capability`, and transport failures use
`RyotClientError("transport")`.

Declarations may exceed 500 IDs. The runtime normalizes and deduplicates them, orders them by
`assets`, `foreground`, then `visible`, sorts within each, and sends at most 500 selected IDs, keeping at most 50 IDs of
the active page above `visible`. Foreground interest populates an entity with its related groups;
visible interest populates only its base level. The optional `assets` interest is foreground interest that also
fetches the full image set the provider lists, so declare it only while a gallery is open. `populationStatus`,
`relatedPopulationStatus`, `translationStatus`, and `assetStatus` each contain `{ availability, state }`. Availability is `missing`, `partial`,
`complete`, or `none`; state is `idle`, `queued`, `running`, `retrying`, `succeeded`, `failed`, or
`cancelled`. Available data stays visible during work or after failure. Idle missing data is not
actively loading. The strict version 1 state
messages contain no request IDs, acknowledgements, credentials, tickets, user IDs, or server fields.
The host owns connectivity and reconnection.

`createRyotQuery` can derive interest from its input and last successful data. Active consumers of
the same registry/query atom share one watch. Updates and document-foreground hints coalesce for 250
ms; an in-flight request finishes before one queued refresh. Hidden retained screens withdraw demand,
and reactivation requests catch-up without discarding cached data.

## Entity Enrichment

`ryot.entities.requestEnrichment({ packageId, entityId, operation, action, idempotencyKey })` asks the
kernel to refresh or retry `population`, `translation` or `assets`. Translation uses the trusted user's
preferred language, never a language supplied by the frame. The runtime supplies the plugin ID
through `pluginIdentity`, refuses a package that does not contribute to the frame with
`invalid-request`, and returns `{ enrichmentRequestId }`: a durable request ID or `null`. Refusals by
the kernel (missing or invisible entity, foreign owner, no provider or an unavailable one) also fail
with `invalid-request`. A successful call notifies mutation listeners,
so the page reads the entity's updated enrichment state. `useRequestEntityEnrichment()` is the matching
mutation hook.

## Entity Editor

`ryot.entities.save({ submission, idempotencyKey, submittedAt })` sends one `EntityEditorSubmission`
to the kernel editor save and returns `EntityEditorSaveOutput`: `{ kind: "saved", entityId }`,
`{ kind: "stale" }`, or `{ kind: "invalid", reason }`, whose `reason` is a kernel `Message`. The submission names its schema with an
`EntitySchemaReference`; the runtime refuses an owner that is not a plugin contributor of the
document with `invalid-request`, and server refusals of the request itself fail with
`entity-save-failed`. A saved result notifies mutation listeners.

`EntityEditorScreen` and `EntityEditor` (from `@ryot-io/plugin-client-sdk/entity-editor`) take the
plugin `packageId`, `entitySchemaSlug`, and edit/create `mode`. They read the editable relationship
slugs from the schema's manifest-declared `editor` and refuse schemas without one. "Add" on a
relationship opens `screens.pickEntity` for the relationship's target schema; selected entities become
targets with empty relationship properties. Edit mode refuses provider-owned sources and carries
the loaded entity and outgoing relationship snapshots as its stale-write baseline, including empty
declared groups. Removing the last target still submits that group. One form
submission keeps its idempotency key and SDK-clock `submittedAt` across retries of the same body; an
edited body starts a new submission.

`@ryot-io/plugin-client-sdk/filters` is the shared filter UI and URL state for saved-view
screens. `useViewFilter(fields)` reads and replaces the `filters` page-search parameter,
`FilterRules`, `FilterChips`, and `ViewFiltersSheet` render the panel, chips, and dialog, and
`activeFiltersMessage` names the trigger. Fields are `QueryFilterField`s, so a plugin declares relationship
fields with `client.pluginIdentity(...)` owners.

## Sections

A section is a module a plugin contributes to a kernel page. A plugin declares placements in
`sections` on its `analytics-section` or `home-section` export. Placement keys are stable slugs local
to that plugin. A composition carries the sections of one slot, and `useAnalyticsSections()` and
`useHomeSections()` read them. Both render through one boundary that owns module, stylesheet, and
render failures, with Retry for load and render failures and page reload for unavailable
dependencies; the compiler rejects section exports that require other host props. Sections reach
only page compositions; plugin routes never receive them. This is shared-realm composition:
contributor bindings scope host capabilities, not isolation between mutually trusting modules. Page
freshness continues to require explicit reload after catalog changes.

### Home sections

The entry default-exports a component accepting `HomeSectionProps`, whose `reference` is the exact
local plugin identity. The kernel Home renderer lists every section in one column under its name and
mounts them all at once, so each section owns its queries, empty state, and retries. A Home
document reports its content height to the host, which sizes the frame to it; sections must not
depend on filling the viewport.

### Analytics sections

```ts
exports: {
	analytics: {
		kind: "analytics-section",
		entry: "client/entries/analytics.tsx",
		automaticEntityPresentations: false,
		sections: {
			activity: { name: catalogMessage("section.activity"), icon: "chart-column", sortOrder: 0 },
		},
	},
},
```

The entry default-exports a React component accepting `AnalyticsSectionProps`, imported from
`@ryot-io/plugin-client-sdk/plugin`. Its `selection` is the shared `ReportingSelection`; `timeZone`
is the authenticated account reporting timezone; `reference` is the exact local plugin identity. Use
that reference in recipes rather than inferring ownership from display metadata or the selected
workspace. `useDrillRequest(props)` holds a section's open drill-down request and clears it when the
reference, time zone or selection changes.

The global renderer owns the page title and section navigation. Only the selected section mounts;
inactive sections do not start queries. Section queries should use `cancelOnUnmount: true`, stable
selection/timezone cache keys, and execution-time schedule clocks. Plugins own their data loading,
missing-data, refresh-error and retry states.

## Entity Browser

`@ryot-io/plugin-client-sdk/browser` is the shared browsing screen used by kernel renderers and plugin
pages. `EntityBrowserController` owns search, layout, sort, filters and their URL state, the result
and sync count line, pagination, empty and error states, and the screen chrome. Callers
supply an infinite query whose pages contain `items` with `entityId`, `name`, and optional `sync`,
and render results for every layout; `EntityBrowserResults` renders entity presentations and the
declared table columns for saved-view items. `EntityCard` is the default grid and list card: artwork
well, linked title, and an optional muted type name (`typeName`) and detail line; omit `typeName`
where every card has the same type. `errorTitle` is the whole message of a failed load, above Try
again. `emptyTitle` names an empty list, such as “No collections yet”; pass `emptyMessage` only for
what that title and the `add` button don't say. A list that holds nothing shows neither search nor
filters. `count` reads the total for the current search and filter once a page shows there is more.
While a sort is chosen, results receive `sorting` and show each item's value for it. An `add` action names its button and
states whether it searches online; only online-search actions offer "Search online" from empty and no-match states.

Caller `menuActions` and **Select** share the frame's **More actions** menu. Passing `selection` adds **Select**. Items become toggles that block their own links and actions,
and a selection bar offers the caller's bulk actions. A selection holds explicit IDs, or every match
of the current search and filter minus exclusions; changing search, sort, or filters clears it.
Before an action runs, `readIds` pages through matching IDs (`ENTITY_IDS_PAGE_SIZE` per page, exported from
`@ryot-io/plugin-client-sdk/browser`) and exclusions are removed. A `screen` action
opens a host screen for all of them and returns whether the person went through with it. A `batches`
action writes `batchSize` items at a time, each batch under its own `idempotencyKey` and
`submittedAt`. The bar shows progress until the last batch, then selection mode ends. After a failure
the page refreshes and **Try again** repeats the failed batch under the same key and continues from
there; selecting again starts a new run. `addToCollectionAction` and `removeFromCollectionAction`
open the kernel collection members screen, and `libraryBulkAction` batches a plugin's operation.

## HTTP requests

`./plugin` exports `HttpClient`, `HttpClientResponse` and `HttpClientError`. Plugin client effects
yield `HttpClient` rather than calling `fetch`, and run on `RyotSchedule.run`, whose runtime
provides the browser `fetch` client; `createTestRyotClock` and `testHttpClientLayer` from
`./testing` provide one whose requests fail. The frame's content security policy allows requests
only to client artifacts, so it reads bundled assets; data goes through `RyotClient`.

## Scheduling

`RyotSchedule` supplies clock reads, delayed callbacks, and scoped refresh Effects from the
provider's Effect runtime. `after` returns cancellation and `run` returns interruption; disposal
interrupts pending work. Callback defects reach the plugin fatal path. `run` work may require
`SecureRandom` for identifiers and `HttpClient` for requests; the live runtimes provide Web Crypto
and `fetch`, and `makeRyotPluginLayer` leaves both to the caller.

`useNow(intervalMs, running?)` (`/react`) re-reads the schedule's clock every interval while
running, for elapsed timers and relative times. `useLocalToday()` returns today's `YYYY-MM-DD` in the
user's time zone and requests a page refresh when the day turns.

Tests use `createTestRyotClock` and advance time rather than faking timers. Bootstrapped page tests
pass the harness's `bootstrap` to `mountPluginPage`; pages own their runtime/schedule scopes while
the harness retains its clock.

`makeRyotPluginLayer` from `./runtime` assembles client, navigation, and an explicit schedule layer for both live
and test runtimes. Construction stays synchronous. Each page builds its own schedule scope against
the harness clock; per-screen React contexts remain separate from these runtime services.

The test clock governs SDK scheduling only. It does **not** drive `AtomRegistry` idle-TTL sweeps
(raw `setTimeout`, 5 min default TTL) or `Atom.swr` staleness (`Date.now()` against a 30 s
`staleTime`), and interested queries never get `Atom.swr` at all. Advancing the test clock past
those thresholds will not expire an atom. Cancel-on-unmount queries, including
managed-asset batches, also skip `Atom.swr`; their refreshes are explicitly requested or scheduled.

`useEntityRefresh` supports controller-owned data and passes a deduplicated batch of updates to its
Effect-returning `onRefresh`. It reveals settle marks only after refreshed values are rendered, and
expires them automatically. `useEntityInterest` only declares the entities a query-owned screen shows.
Identity changes and unmount discard queued work. Transient transport and disposal failures do not
crash a screen; invalid input and unsupported capabilities remain explicit.

## Client Pages And Routing

`PluginRouter` retains a stack of screens and reconciles it only from the kernel entry `index` and
stable `key`; paths never imply push, pop, or replace. Each screen is one history entry showing one
content identity: the screen component its location resolves to. Locations rendered by one component,
whatever their path, parameters or search, are the same screen, so a replacement between them updates
the mounted screen in place and keeps its state. A replacement that keeps the key but resolves a
different component mounts a new screen. Route targets contain `path` and optional `search`.

Scroll and focus follow the shared view history from the UI SDK, kept by the navigation store for the
frame session so it survives document replacement:

- A new screen (push, kernel replacement, or a same-key replacement with different content) opens at
  the top, and focus moves to its screen container.
- Returning to a retained screen keeps its scroll position and refocuses the element that last had
  focus in it. A screen remounted for an entry it showed before, after the stack dropped it or the
  document was replaced, restores its saved scroll position as its content grows.
- An in-place location update of the same screen, such as a page-search replacement, keeps scroll and
  focus.

Focus moves only while the frame document has focus, never for the session's first screen. The kernel
moves focus out of the frame when a navigation shows a different document.
Entity targets contain only `entityId`; the kernel builds the canonical URL and returns an entity
location with `entitySchemaSlug`. A `{ kind: "plugin-preferences", packageId }` target resolves to the
matching workspace installation in the kernel and is unresolved when no installation matches. A
`kernel-page` target with `page: "plugin-preferences"` opens the plugin-preferences index.

Plugin authors default-export public page components and presentation definitions from manifest-named
entries. They do not mount or bootstrap an application. The compiler generates the route or
selected-page registry and one bootstrap that owns the document's single React root. The same runtime
hosts plugin routes, entity pages, saved-view renderers, and workspace homes.

`usePageContext` exposes target, renderer, settings, optional named data sources, and route parameters.
Settings and data-source values are page inputs, not executable source or artifact identity.

Retained screens keep their React keys, entry key plus content identity, and use
`visibility: hidden`, preserving state, layout, and scroll position. `leading` selects visible back, drawer, or no control; `edgeBack` independently
enables a kernel-granted interactive edge. A gesture commit requests kernel navigation and owns its
settling animation. Pop animation runs only for compact layouts and when reduced motion is not
requested; screen retention is unconditional.

The kernel supplies `compact`, safe-area insets, and history identity. Plugins must not substitute
iframe media queries or browser history inference for those values.

Screen shells own transition transforms; scroll containers live inside them so fixed descendants do
not inherit an unintended transformed containing block. Pinned chrome uses
`PluginScreenFrame.floatingAction`. Visibility comes from rendered screen roles; imperative writes
are limited to transition transforms and scrim opacity. Shared focused-field visibility is installed
in every plugin document because the host cannot inspect sandboxed focus.

The active screen reports its content height (its children's extent plus bottom padding) over the
bridge whenever its children or their sizes change. A host that embeds a document inline, such as
Home's sections, sizes the frame to that height; full-page hosts ignore it.

`PluginScreenFrame` composes one toolbar from caller `actions`, `viewOptions`, `primaryAction` and
`menuActions`, in that order, and the compact bar from `barActions`, a view-options button, and the
overflow menu. `viewOptions` is controlled by its caller and owns its triggers, the `F` shortcut, and
the filters sheet (titled `compactTitle` in compact layouts). `menuActions` renders as a single
**More actions** menu so secondary screen actions never widen the toolbar. Its `title` (and
`usePluginTitle`) takes `DisplayText`: a message, or user-authored text such as an item's name. The
frame renders it and publishes it unrendered, and the host renders it in the shell, accepting
messages only from namespaces the document receives. `useStampedMessages(packageId, catalogMessage)`
builds the plugin's own messages stamped with its namespace for such props.

Shared Layers construct synchronously and React context distributes their services. Location,
screen, and active-screen contexts remain per-screen because several retained screens coexist.
`RyotNavigationService` exists only in plugin artifact runtimes; drawer requests and title publication
belong to router navigation rather than public `RyotClient` capabilities.

## Static data requests

`client.data.query(recipe, arguments, options?)` sends a `PluginExecutionRequest` and decodes with
the recipe. Recipe parameter labels are `AuthoredPropertySchema` text, which the host stamps.
Options carry `pages`, `filter`, and `sort`; runtime values never rebuild the authored document.
`selectRecipe(recipe, name)` retains the full document but executes and decodes one named result.
`client.data.execute(request, decode)` supports stored references; `client.data.describe(source, arguments?)`
returns server-authorized parameter and control metadata. Both preserve query cancellation across
the iframe bridge.

`createRyotQuery(recipe)` keys its shared cache by document hash, selected query, and canonical request
values. Pass `{ arguments, pages?, filter?, sort? }` as hook input. Keep rolling reporting/filter
selections stable; the server supplies the execution clock.

## Declared Queries

`client.data.queryDeclared(contract, source, arguments, options?)` executes a declared query and
decodes it with a `DeclaredQueryContract`, the parameters and decoder screens import from
`shared/`: a recipe for a document query, or the `defineQueryContract` result a computed query's
`defineQuery` script shares. `source` is a `plugin` source naming the manifest query.
`client.data.describe` accepts the same sources.

Use `EntityResults` with the typed presentation envelopes returned by a declared rows query with
`presentation: { entityId: "id", scope: "entity" }` (or `"owner"` for owner enrichment). The backend
resolves each entity's plugin declaration. Pass the decoded envelopes and references to the SDK;
`prepare` receives the declared data and captured clock, timezone, and optional settings. It is pure
and has no query client. Missing or invalid data fails explicitly. An optional `entity` definition
selects a separate public renderer; without it, both scopes use the same prepare/component pair.
Paginated results are prepared separately when their captured contexts differ.

Draft previews are read-only frames: operations, collection writes, entity saves, uploads and
enrichment all fail with the displayable `read-only-frame` reason, and `formatError` renders it. The
host marks every request from the frame and the server refuses each write endpoint. Kernel screens
such as the entity picker and collection editors do not open in draft previews.

`EntityResults` and `EntityBrowserResults` accept `navigationEnabled` (default `true`); `false`
renders nested SDK links as static content, including table rows and imported presentations.

## Pictures of a screen

`SaveScreenImage` takes a picture of the whole screen it is on, however far that screen scrolls, and
passes it to the host as `export-file`. The picture leaves out the compact bar, action docks and
anything marked `data-capture-omit`. The host shows it before saving, so a dismissed dialog is not
an error. Images from other sites draw as gray, because the document's policy blocks reading them.

The semantic `device({ action: "export-file", source, fileName })` capability passes a nonempty Blob
of at most 20 MiB to the active host. The host owns browser downloads and native temporary-file
sharing; plugin code receives no filesystem, authenticated URL, or native platform authority.
