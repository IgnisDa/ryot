# Entity enrichment

Entity enrichment runs provider population, translation and image sets (`assets`) as durable work. One job runner settles requests of all three; translation and image sets also share their admission and commit rules (`provider-operation.ts`). Entity data and translation overlays are shared data; request state records the applicable requester's activity.

## Status

`populationStatus`, `relatedPopulationStatus`, `translationStatus`, and `assetStatus` each contain `{ availability, state }`. Availability is `missing`, `partial`, `complete`, or `none`; state is `idle`, `queued`, `running`, `retrying`, `succeeded`, `failed`, or `cancelled`.

Availability describes persisted entity data and is shared for the entity. Related availability is `none` unless the entity's provider populates related data for its schema: the provider root, or a child schema its `relatedInputs` declare (see [child related groups](../providers/README.md#child-related-groups)). State comes from the latest applicable request for the requester; translation state also matches the requested language and canonical content generation, and asset state the current asset generation. A missing or partial value does not imply active work. An idle state means there is no applicable active request. See [RyotQL derived fields](../../ryotql/README.md#derived-fields) for the catalog contract.

## Provider population

The `details` provider input is `{ externalId, level? }`; `level` is `base` or `full` and defaults to `full`. Provider data is authoritative. The kernel does not supply existing properties to `details` or preserve omitted old property keys when it writes provider data.

A `base` population writes the root entity and child entities and publishes that data before related data is fetched. A `full` population waits for all related pages and required authoritative sweeps before it marks related data complete. Each page is written as it arrives, so clients can see partial relationships while the full population is still running. A full population does not report related availability complete if a page or required sweep has not finished successfully. Provider pagination is described in the [plugin authoring reference](../../../../../../apps/docs/src/content/docs/plugins/reference/package-layout.md#paged-related-groups).

## Translation inputs and freshness

A provider with a `translate` operation declares `translationInputs`: supported entity-schema slugs mapped to the canonical property keys the operation needs. The declaration is pinned with the provider script revision. The kernel supplies only those selected canonical properties. Missing selected properties or an oversized translation input fails closed; the kernel does not fall back to passing all properties. A provider's `relatedInputs` select child properties the same way.

Canonical `contentGeneration` increments only when entity `name` or canonical `properties` change. Translation work captures that generation, and the overlay stores it as `sourceContentGeneration`. Commit accepts an overlay only while its source generation still matches the entity, so stale translation work cannot replace an overlay for newer canonical content.

A successful empty translation result is a negative-cache success, not a failure. The request state remains `succeeded`, distinct from `failed`, even though translation availability is `none`.

## Image sets

A provider with an `assets` operation lists every image it has for the schemas its `assetInputs` declare. Population saves only the images its details result carries. The full set is fetched when a page declares `assets` interest in the entity, or through an explicit request, and never by imports or refreshes. `assetStatus` availability is `none` without such a declaration or before the first population, `missing` with no images held, `partial` with some, and `complete` once the full set for the current `assetGeneration` is published.

A later details result advances `assetGeneration`, so availability returns to `partial` while the held images stay readable, and the next interested page fetches the set again. A `source-limited` result keeps the held images and settles as succeeded; a page does not ask again until the generation advances. A failed fetch also waits for an explicit retry. See [provider assets](../providers/README.md#provider-assets) for storage.

## Request lifecycle

Admission persists the request and queues its job in the same transaction. The request retains operation, target, requester, and captured execution data; each attempt keeps the request's causation linkage. `enrichment-updated` is a status/progress refresh hint. It does not trigger translation progression or settle client progress; `populated` is the progression signal.

Automatic retry is bounded to three attempts total. Only `infrastructure` or `timeout` failures with no boundary code/data are retried, 5 and then 10 seconds apart. Other failures are terminal for that request.

`POST /entities/:entityId/enrichment` selects `operation: "population" | "translation" | "assets"`,
and `action: "refresh" | "retry"`. It returns `enrichmentRequestId`, or null when no work is
admitted. A retry links to the caller's failed or cancelled request. A refresh does not require a
failure. A resent request joins the compatible active request.

Population admission is shared by imports, populate requests, plugin workflows, refresh and retry. Compatible
active requests share one fetch under the same provider, external ID, schema owner, data scope,
and revision/config pin. Requester rows retain separate account authority and outcomes. A refresh
never joins an ensure-only request, and full work never joins base-only work. Each owning request
queues one job, interactive before background; each process runs at most eight. A page that asks
in the foreground for an entity with only base work in flight admits full interactive work, and admitting
full work cancels the same requester's unclaimed base request for that target unless another requester
joined it. At most 1,000 active
requester rows exist across the installation and 50 per user. Queued jobs hold no sandbox slot.
Manual refresh can reuse a successful matching refresh for one minute; failed work has no cooldown.

Each provider write transaction locks and checks its active owning request. Settled or cancelled
work cannot resume writing after its successor starts. Existing data remains readable during work;
partial failure retains committed base data and successful related pages. Provider refresh does not
write user history, annotations, library intent, or other user choices, and does not recursively
refresh the related graph. Existing provider-change detectors still run.

Manual population refresh requests the caller's current-language translation after canonical work,
including unchanged canonical content. It does not refresh every language. Translation commit checks
both canonical generation and the latest admitted translation request for that entity/language, so
an older same-generation translation cannot replace a newer refresh. Explicit translation admission
failures also retain a failed request and expose Retry without invalidating successful canonical data.

## Freshness contract

`entity.providerCheckedAt` is the latest successful provider details check whose root and child sets
committed. It advances for unchanged successful responses, not for cached ensure results, admission,
or failures before that boundary. It is separate from request activity and generic entity edits.
Related completion remains separate: a base success is not proof that authoritative related pages
finished. Last successful check evidence survives later failed requests and request-history pruning.

Successful data whose schema declares a refresh interval is refreshed when a page asks for it after
that interval, at most once per day while the provider keeps failing. Other data refreshes only on
explicit request or through a plugin workflow. Future alert delivery must require
a successful canonical/inventory check within its declared freshness window and completed inventory
work when that inventory is needed. Translation and generic update times cannot satisfy that gate.
An alert producer must refresh or defer stale candidates and define its window/catch-up policy before
shipping; display queries can continue to show cached data. This feature sends no alerts.

The job settles its request and releases its retained actor/script registration. The transaction
that settles a request, its joined requests or a cancelled one completes each waiting workflow's
deferred (the `completes` target stored at admission) and notifies other waiters; a request that joins
settled work completes its waiter at admission. Joining locks the joined request, so its settlement
sees every request that joined it. The frequent cron fails at most 100 active requests per pass whose job no longer exists, such as one deleted with its account. Superseded terminal requests are pruned after 168 hours.

Requests are deleted by cascade with their account, their private plugin or their entity. Account
deletion first cancels, in its transaction, the active requests it would delete (those the account
scopes or requested, and those of its private plugins' providers) with the requests joined to them,
so their waiters fail instead of waiting. An entity deletion, by a change set or by graph
collection, cancels its entities' active requests the same way. An inactive private plugin is not deleted while any of its
providers' requests is active.

## Coordinated rollout

The schema is shipped as a generated fresh baseline. Rebuild shipped and private plugin artifacts for the same release; mixed-release script replay is unsupported. Legacy imports follow the [server migration guide](../../../../../../apps/server/src/migrations/README.md). Restored dependencies start without a related-completion stamp and are rechecked lazily when a page asks for them interactively; see [backups](../../backups/README.md).
