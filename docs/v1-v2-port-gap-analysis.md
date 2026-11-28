# V1 → V2 Port Gap Analysis

## Scope and evidence

Code inventory audited on **2026-10-26**, against repository commit
`e85f5099664211919552cca54b26c8ffe97541d5`. This is a legacy engineering reference,
not maintained product documentation; maintained user documentation lives in `apps/docs`.

The current-status inventory was reconciled on **2026-11-14** against commit
`76864f869ac08cc6a8fb5522465005e70bfb5ee1`, including the post-Order-19 publication,
query, page-authoring, assistant and access-control changes. This was a source/documentation
check, not a new execution of the historical validation suites. Dated acceptance records
retain their original evidence; supersession notes distinguish earlier implementations from
the current inventory. Orders 20–21 were implemented and validated on **2026-11-15**; their
acceptance records below describe that subsequent change.

The comparison covers V1's public operations, HTTP handlers, scheduled work, dependent
utilities, data models, preferences, and client screens. It maps these to executable V2
services, plugin declarations/scripts, recipes, client surfaces, and migration mappings.
Generated files, dependency trees, build outputs, and historical migration steps are not
separate product features. Test references below are evidence of existing coverage, **not
a claim that those tests were run for this documentation audit**. Provider declarations
and fixtures do not prove that every upstream service works live.

### Current source map

| Area                            | V1 reference                                | V2 implementation                                                                                                     |
| ------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Backend assembly and jobs       | `crates/backend/src/{common,main,job}.rs`   | `apps/server`, `kernel/backend/src/boot`, `kernel/backend/src/platform`                                               |
| Public API                      | `crates/resolvers`, `crates/graphql`        | `packages/contract/src/modules`, kernel routes, plugin operations                                                     |
| Business logic                  | `crates/services`, `crates/utils/dependent` | `kernel/backend/src/modules`, `plugins/{media,fitness}/backend`                                                       |
| Models and persistence          | `crates/models`, `crates/migrations`        | `kernel/backend/src/schema`, contract schemas, plugin `manifest/schemas`                                              |
| Metadata providers              | `crates/providers`                          | `plugins/media/backend/providers`, `plugins/fitness/backend/providers`                                                |
| Plugin execution and authoring  | Compiled-in Rust services/providers         | `kernel/sandbox`, `packages/plugin-{backend,client}-compiler`, plugin SDKs, `packages/plugin-archive`, `packages/cli` |
| Client                          | `crates/frontend/app`                       | `kernel/client`, plugin `client` directories, `packages/kernel-renderers`                                             |
| Queries                         | Domain-specific Rust services               | `packages/ryotql`, `packages/ryotql-recipes`, plugin `shared/*recipes.ts` and `manifest/queries.ts`                   |
| Page authoring and agent access | No equivalent                               | `kernel/backend/src/modules/{pages,assistant,agent-tools,mcp}`, kernel Pages/Ryo settings and client surfaces         |
| Credential access management    | Auth tokens                                 | `kernel/backend/src/modules/{accounts/auth,oauth-connections}`, kernel Settings → Access                              |
| Deployed V1 data conversion     | Not applicable                              | `apps/server/src/migrations`                                                                                          |
| Companion clients               | `apps/browser-extension`, `apps/kodi`       | Same directories; extension now uses the V2 contract                                                                  |

The former `apps/backend`, `apps/app-backend`, `modules/ryotql`,
`lib/sandbox/scripts/providers`, `modules/god-mode`, and `modules/legacy-bootstrap`
locations are not the current source map.

### Status rules

- **Covered**: the behavior has a concrete implementation and a usable API or client path.
- **Reshaped**: a concrete replacement exists, but its contract or semantics differ.
- **Partial**: a feature works, but identified V1 behavior or client controls are absent.
- **Missing**: no equivalent producer, command, recipe, or client path was found.
- **Excluded**: a retained exclusion or documented omission; not an automatic port task.

No GraphQL-shaped endpoint is required for parity. V2 reads persisted rows through
RyotQL; HTTP reads serve non-row results such as jobs, files, health, and process state.
Generic query or write capability alone does not count as a finished domain feature.

## Summary

The old backlog overstated the missing surface. Account exports/restores, genre entities,
collection update/delete and contents, custom-entity editing, event editing/deletion,
fitness record rebuilding, Calendar, Pro verification, and admin log downloads now exist.
Recommendations, watch-provider display, media home queries, and episode progress also
have client consumers, not only hand-built test queries.

Orders 1–19 are complete, including notification producers, retention, analytics and the
history/review controls. Bulk collection add/remove and collection review management also
have usable client paths. The owner approved two additional ports on **2026-11-14**:
Analytics image export (Order 20) and original-language metadata limited to the source/type
combinations that supplied it in V1 (Order 21). Both are complete as of **2026-11-15**. Media
trailers/videos will not be ported. Completion of the numbered backlog does not mean exact V1 parity.

V2 also provides authored Pages, Ryo, MCP and credential write-access controls. Publications
support kernel selections and user pages in live or snapshot mode; these additions extend the
platform inventory without creating new V1 port commitments.

The owner approved the feature-by-feature entitlement policy on **2026-11-15** as Orders 22–23
(credential-scoped query access, then unified entitlements); both are implemented. No equivalent
was found for V1's media-consumed-during-a-workout panel. Provider-source exercise merging is
implemented. The owner declined the other proposed ports on 2026-11-10: the workout media panel, exercise analytics exclusions, standalone genre pages,
random sorting/context-specific presets, and old preferences/operator settings.
See the remaining inventory below; these are not automatic commitments to restore V1 behavior.
Default collections, immutable history, a nightly calendar table and destructive workout replay
are **not** accurate descriptions of the current V2 design.

## Recommended implementation order

### Agreed product direction

The owner confirmed these choices after the code audit:

1. **Keep V2's redesigns.** Close missing user capabilities, not every difference from a V1
   table, API, preference or job. Keep lifecycle-derived lists, explicit monitoring,
   source-preserving projections and managed assets.
2. **Prioritize daily use after correctness.** Editing, ratings, refresh, ordering and browse
   controls come before new alerts and complete analytics.
3. **Library membership is explicit intent.** Keep an item until the user explicitly removes
   it. Removing its last activity, review or collection entry must not automatically remove
   its library membership. V1 reason recomputation/automatic membership removal is therefore
   **not planned**, rather than an unresolved port gap.

The sequence below is the recommended backlog, not an effort estimate or authorization to
implement it all at once. Dependencies are hard prerequisites; row order otherwise states
product priority. Independent work can proceed without waiting for every earlier row.
An item closes only when its intended behavior has a usable client path, not just an API.
Completion status tracks this roadmap, not the inventory's parity labels: **Pending** means the
completion gate is still open, **In progress** means implementation or validation is underway,
and **Done** means the accepted behavior and validation results are recorded below.

### Phase 1 — Correctness and daily use

| Order | Completion status | Feature to implement                                       | Depends on                                                                                                                                                                                              | Completion criteria                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----- | ----------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Done              | **Settle and implement history-correction behavior**       | Agreed: repair automatic consequences; preserve explicit records and overrides; suppress explicitly deleted automatic occurrences; keep corrections silent and retain provider-time completion evidence | The bounded, resumable implementation replaces the unbounded ledger. Runtime acceptance, status/retry controls, and final validation pass. See the Order 1 acceptance record below.                                                                                                                                                                                                                                                                                                                                                                                        |
| 2     | Done              | **Wire existing custom-media/person/group editing**        | Existing entity editor/save capability                                                                                                                                                                  | Add owner-only edit entry points and update-mode routes; reuse the shared editor, declared outgoing links and stale baselines. Derive publish year when absent and a date is supplied. Existing fields/assets survive unrelated edits. This does not require building custom episode authoring first.                                                                                                                                                                                                                                                                      |
| 3     | Done              | **Support rating-only Media reviews**                      | Existing review events and operations                                                                                                                                                                   | Create, read, edit and delete a rating without requiring text. Keep at least one of rating/text, the 0–100 storage scale, ownership checks and retry safety. Imported rating-only records are editable without inventing review text. Alternate display scales shipped separately in Order 19.                                                                                                                                                                                                                                                                             |
| 4     | Done              | **Add explicit provider refresh**                          | Existing population/enrichment workflows                                                                                                                                                                | Successful provider data can be refreshed from Media detail screens with progress, failure and retry controls. Shared bounded admission, write fences, current-language translation refresh, and successful-check freshness evidence preserve saved data and user intent. See the Order 4 acceptance record below.                                                                                                                                                                                                                                                         |
| 5     | Done              | **Add collection member reordering**                       | Existing memberships and rank reads                                                                                                                                                                     | Server-owned moves, sparse integer ranks, transactional respacing, revision-fenced pagination, retry-safe submissions and shared pointer/keyboard controls with haptics are shipped. Real dump migrations preserve complete collection order. See the Order 5 acceptance record below.                                                                                                                                                                                                                                                                                     |
| 6     | Done              | **Finish everyday library and collection browsing**        | Existing recipes/filter primitives                                                                                                                                                                      | Media and Fitness entity schemas declare source, lifecycle state, rating, date and activity filters and sorts; entity browsers and collection detail compile search, count and pages from them without kernel branches on plugin IDs. Stored library summaries keep V2's cycle-aware state. See the Order 6 acceptance record below.                                                                                                                                                                                                                                       |
| 7     | Done              | **Complete custom relationship and episodic authoring**    | 2; 1 for changes affecting recorded coverage                                                                                                                                                            | Add user-owned custom seasons/episodes and the missing creator/group association controls, with ordering and ownership validation. Define what happens when an edited/deleted child has history; do not silently delete history. Keep provider-owned inventories read-only to ordinary custom editors. See the Order 7 completion record below for shipped scope and the limits of recoverable validation evidence.                                                                                                                                                        |
| 8     | Done              | **Expose Media merge and explicit removal/clear controls** | 1; agreed persistent-membership policy                                                                                                                                                                  | Ship one confirmed destructive **Remove from library** action that clears the caller's history, reviews, annotations, monitoring, collection memberships and correction evidence, including child data. Preserve metadata and structural links. Already-running and future imports/integrations may restore data normally; add no exclusion state. Merge keeps same-schema/identity rules, destination conflict values and explicit records; missing or ambiguous child mappings reject before any writes with actionable errors. See the Order 8 acceptance record below. |

Rows 2, 3 and 4 can proceed independently once any relevant correctness contract is settled;
there is no technical dependency between rating-only reviews and collection ordering.
Phase 1 does not require completion of the later analytics or notification work.

### Phase 2 — Safe cleanup

| Order | Completion status | Feature to implement                               | Depends on                                                        | Completion criteria                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----- | ----------------- | -------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 9     | Done              | **Clean up removed and abandoned managed assets**  | 2 and 7 for editor integration; existing managed-reference checks | Schedule or request cleanup after committed edits/deletions, not before them. Recheck ownership and live references, including retained workflow evidence. Shared/retained assets survive; unused uploads and previously saved removed assets eventually disappear. Failure is retryable and does not turn a successful edit into data loss. See the Order 9 acceptance record below.                                                                                                   |
| 10    | Done              | **Collect genuinely unreferenced provider graphs** | 8 and the explicit-membership policy                              | Define graph roots and traversal before deletion. All users' library memberships and owned data, current relations, active work and retained dependencies must be considered. Collect eligible unused provider entities/children/genres and associated runtime data in bounded, retry-safe batches. Do not infer that an entity is disposable merely because it has no events, and do not port V1's association-join deletion rule literally. See the Order 10 acceptance record below. |

These are storage-maintenance tasks, not a reason to postpone usable Phase 1 features.
Asset-reference and entity-reachability rules are different; one collector must not borrow
the other's deletion criteria. Do not enable destructive collection before its safety cases
are covered. A stored backup is self-contained; a live export/restore may still retain work
that cleanup must respect.

### Phase 3 — Upcoming content and alerts

| Order | Completion status | Feature to implement                                      | Depends on                                              | Completion criteria                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----- | ----------------- | --------------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 11    | Done              | **Complete the upcoming feed**                            | 4; existing Calendar sources                            | One Media `upcomingRecipe` replaces the show/anime airing recipes and feeds the home **Upcoming** rail from show/podcast episodes, anime airings and monitored releases. Monitored titles plus in-progress/caught-up episodic titles appear; a **Days ahead** setting (default 14) bounds the window and the soonest 20 show; **One entry per title** (default on) keeps each title's soonest item with "+N more". Calendar stays query-based. See the Order 11 acceptance record below.                                                                                                                                      |
| 12    | Done              | **Add entity reminders**                                  | Existing durable scheduling, subscriptions and delivery | Persist due state and expose create/edit/cancel controls. Use fixed UTC instants with selectable IANA zones, five-minute default scans and bounded overdue catch-up. Deduplicate delivery admission per reminder occurrence across restart/retry, then record the outcome and settle reminder state. Report uncertain external delivery without automatically sending a duplicate; do not promise exactly-once delivery by third-party channels. Do not recreate a mandatory Reminders collection; preserve ordinary library membership. Restore and convert unfinished historical work as inactive Needs scheduling records. |
| 13    | Done              | **Add release-day notifications**                         | 4; existing monitoring/subscriptions                    | Media signal schedules (row 14) declare release delivery; a kernel worker notifies monitored releases once per occurrence and recipient on the recipient's reporting-timezone day with two-day catch-up and provider freshness deferral. Display and refresh stay separate from delivery. See the Order 13 acceptance record below.                                                                                                                                                                                                                                                                                           |
| 14    | Done              | **Add stale-progress and newly-available-episode alerts** | 1 and 13                                                | Plugin signal schedules replace Calendar source delivery as the one date-driven notification mechanism. Pro-gated in-progress/on-hold nudges fire once per stale period at 7/14 days; unmonitored caught-up shows and podcasts get “more episodes available” instead of a Completed→Watchlist move. Monitoring is never enabled implicitly. See the Order 14 acceptance record below.                                                                                                                                                                                                                                         |

Reminders are independent of the upcoming feed and can proceed in parallel with row 11. Row 13
settled its own timezone, missing-date and freshness rules, so it no longer waits for row 11.
The historical Order 12 implementation plan (`order-12-entity-reminders-plan.md`, no longer present in this checkout) recorded the scheduling,
restore, V1 conversion and retention decisions, implementation sequence, and real-dump acceptance gate.
Use current feature-owned workflows; extract shared scheduling machinery only when the
implementations show a real common need. Reuse existing channel adapters; Order 12 strengthens the
shared notification admission and delivery-outcome path for all callers.

Implementation began on **2026-10-28**. The shared notification owner, account fences, per-channel
claims/recovery, reminder commands and worker, clear/merge/delete attachment, graph retention,
inactive backup/V1 conversion, shared host/account UI and Media/Fitness actions are implemented.
Backend, Media and Fitness validation passed 47 Turbo tasks (the backend passed 341 files and 2,893
tests before two later race tests were added). An unrelated pruning-test clock jump was fixed after
a timeout. The final affected backend run passed 40 Turbo tasks, 341 files and 2,897 tests, including
both due-command races and the review fixes. The
selected process-loss e2e passed: an acknowledged channel remained accepted, a held request became
Unknown after restart, and neither request repeated. The client passed 145 files / 1,201 tests,
including retry, readiness, outcomes and nested Back ownership. Browser acceptance passed
Media/Fitness management, restored replacement and a device-timezone change without shifting the
saved instant. All selected notification, subscription, account-reset, backup, user-data and
observability e2e files passed individually.

Real normal/larger dumps completed migration-only restart and ordinary-startup acceptance, with no
historical reminder sends. A separately restored controlled copy covered invalid-date refusal,
exact date/text conversion, interruption while legacy tables remained, preservation of a later edit,
and explicit rescheduling by the migrated owner. `file3.sql` still refuses an unrelated blank legacy
genre; the original dump was preserved. Full commands, counts, hashes, timings and limitations are in
the historical plan's acceptance evidence, which is no longer present in this checkout.
The read-only review, its three fixes and scoped cleanup are complete. Final repository checks passed
38 Turbo tasks and type checks across 30 projects; server/docs builds passed eight tasks. The final
non-e2e test run passed all 51 Turbo tasks, including the Fitness measurement-editor case after its
readiness fix. Order 12 is Done.

### Phase 4 — Discovery, analytics and lower-priority account controls

| Order | Completion status | Feature to implement                            | Depends on                                                                                              | Completion criteria                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----- | ----------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 15    | Done              | **Ship collection recommendations**             | 4 and 6                                                                                                 | A Media-owned recipe ranks every title suggested by collection members by suggesting-member count, with name search and cursor pages, behind a generic `collectionPages` collection-detail action. Members and known NSFW titles are excluded; library titles stay marked. Empty, exhausted, no-match and missing-collection states are distinct. Home keeps the latest-completion design. See the Order 15 acceptance record below.                                                                                                              |
| 16    | Done              | **Complete the analytics experience**           | 1; a metric contract and the exclusion decisions below                                                  | The unified Analytics destination provides Media and Fitness totals, comparisons, grouping, trends, hourly activity, rankings and drill-downs with the agreed historical facts, units, date and timezone semantics. Targeted API/browser coverage and both real datasets pass correctness, readiness and restart acceptance. See the Order 16 acceptance record below.                                                                                                                                                                            |
| 17    | Done              | **Add self-service account rename**             | Existing account authentication                                                                         | Account settings edit the current user’s display name with validation, save/retry feedback and refreshed identity on web/native. Demo sessions cannot rename. Admin-on-behalf rename, V1 roles and the onboarding-tour flag are excluded by agreement.                                                                                                                                                                                                                                                                                            |
| 18    | Done              | **Share collections and saved views read-only** | 5 and 6; existing saved views and backups                                                               | Owners publish a kernel collection or entity-browser saved view with labelled, expiring, revocable links, an in-app preview and a status check. Subsequent work adds user pages, live/snapshot modes and owner-controlled visitor parameters; see [current publications](#current-publications). Visitors need no account. Backups retain definitions and captured snapshot dependencies, but never links or visitor sessions. Collaborators and V1 access links are not reproduced. See the historical Order 18 acceptance record below.         |
| 19    | Done              | **Add history and review controls**             | 1 and 3; the 2026-11-10 decisions in the [Order 19 acceptance record](#order-19-acceptance--2026-11-10) | User-selectable rating scales (100, 10, 5 stars, 3-point smiley) as a kernel preference across Media, Fitness and collection reviews; one Media position model with episode/chapter/volume reviews; a review's optional link to one consumption event with kernel event-reference integrity; same-parent episode retargeting; multiple consumption sources; progress started dates and optional time of day; manga volume tracking with next entry and completion. Review visibility is not reproduced. See the Order 19 acceptance record below. |

#### Order 15 acceptance — 2026-11-08

Plugins declare `client.collectionPages` (label, icon, owned schemas and a declared route with a
`$collectionId` segment). Collection detail reads them through the RyotQL `plugin.clientCollectionPages`
field and shows a header action only when the collection contains members of those schemas; the
kernel never names Media. Media declares **Recommendations** for its built-in title schemas.

The Media page uses every collection member, not V1's random sample of ten, and triggers no provider
refresh. Titles rank by how many members suggest them, then name and ID. It excludes collection
members and known NSFW titles regardless of the NSFW setting, matching the other discovery surfaces,
and keeps library titles with the in-library mark. Search lives in the page address. Copy separates a
collection whose members have no suggestions, one whose suggestions are all members, a search with no
match, and a missing or inaccessible collection.

Validation: `bun run check` passed 38 tasks. Root Turbo tests passed for contract, RyotQL recipes,
kernel renderers and Media; the backend passed 2,792 of 2,793, with only the backup streaming memory
test exceeding its RSS limit under the parallel run; that file passed alone. The discovery recipe API
file (5 tests), the new collection recommendations browser file and the collection detail browser file
(7 tests) passed individually. Desktop, compact and dark captures were inspected.

Order 17 ships only self-service display-name editing in Settings → Account. The existing profile
card contains a labeled name field and Save action with pending, success and retry feedback; failed
saves retain the draft. The server trims names and requires 1–100 characters. Shared demo credentials
cannot rename; ordinary owner credentials remain unrestricted. The client refreshes account identity
after saving, using the same OAuth application path on web and native.

Validation: `bun run check` passed; root Turbo tests passed for contract (299), backend (2,793), and
client (1,189). Targeted `user-settings.test.ts` and `auth/demo-access.test.ts` acceptance passed
(14 tests), including persistence, account isolation, validation, current UserInfo and demo rejection.
Client route tests cover saving, identity refresh, pending controls, failed-save retry and demo UI.

Order 16 implements the unified Analytics destination, partial-consumption and historical-snapshot
rules, reporting timezone, Fitness semantics and shared charts. The approved implementation plan is
preserved in Git at `e96b847750:docs/order-16-analytics-plan.md`; it was removed from the working tree
in `eca3233162`. Its historical evidence predates the follow-up redesign.

#### Order 16 acceptance — 2026-11-08

Validation uses the redesigned code at `eca3233162` plus the transaction-handoff and rebuild-discovery
fixes found by this run. Targeted API/browser runs passed serially across 23 distinct files, covering
reports, paging, navigation, preferences, corrections, imports, integrations, backups and Fitness
history. Sixteen captured Media and Fitness charts were inspected at compact/desktop sizes in
light/dark themes.

Normal startup against both isolated migrated datasets exposed a sandbox-recycle failure: host-call
fibers inherited a released SQL transaction and subsequent folds deferred indefinitely. The handoff
now replaces that inherited transaction with the caller's transaction, or removes it for root work.
Stored completions, historical contribution facts and runtime capacity limits are unchanged. A
regression test covers both transaction and root handoffs; an accelerated local probe passed five
recycle cycles, and the larger dataset completed two normal recycle cycles. Rebuild discovery also
includes projected relationships whose source entities have no listened-to events. Previously those library-only entries remained pending after migration or restore.
The acceptance databases resumed 49 and 20,993 missing subjects through normal fold jobs, without
rewriting their source history. A backup/restore regression covers the same case.

Both isolated datasets pass independent comparisons against their original V1 source history and
live Media/Fitness reports. All-time and custom-period reports cover totals, previous periods, trends,
hours, rankings and processing state. Persisted historical properties validate against their active
schemas; the source oracle also checks frozen contribution facts, workout records, units and ownership.

| Dataset | Live report selections | Report checks | Schema-validated records | Mismatches |
| ------- | ---------------------- | ------------- | ------------------------ | ---------- |
| Normal  | 2                      | 42            | 120,498                  | 0          |
| Larger  | 138                    | 2,830         | 673,208                  | 0          |

Both finish with every derived value and enabled library membership ready, no remaining fold jobs,
and no failed jobs. Source events, migration reports and derived values are identical before stopping,
after stopping, after restarting and after final shutdown. Neither creates automation work or
disabled-user derived values. Original dumps and application databases remain untouched; private
data and acceptance evidence stay local in ignored `tmp/order16-acceptance/`.

Final validation passes: `bun run check` covers all 30 projects, followed by root-level filtered
Turbo tests for the backend, Media, Fitness, renderers, UI SDK, client SDK and contract (48 successful
tasks). The backend run includes 2,793 passing tests. Read-only review and main-session cleanup are
complete; temporary acceptance scripts are removed from the working tree. Order 16 is Done.

The previously approved query-latency waiver and the larger source dump's 107 unavailable original
assets remain accepted limitations. They do not waive correctness, readiness or restart stability.

#### Order 18 acceptance — 2026-11-09

Historical implementation and validation record: subsequent work replaced the publication query
scope and source limit described here and added user pages, snapshots and visitor parameters.
See [current publications](#current-publications) for the current authority, limits and backup model.

V1 access links shared a whole account view and were consumed by count or expiry. V2 replaces them
with publications: a publication's source is a kernel collection or an entity-browser saved view,
resolved on every request, so membership, item and saved-view query changes appear without
republishing. Collection detail and entity-browser saved views have a **Share** action that publishes
with a title and owner-name choice and creates the first link in one step; Settings → Publications
lists publications with their item count or why one needs attention, links, preview, editing, stop
sharing and deletion. Links are labelled, may expire, are shown once and are stored only as hashes;
the secret travels in the URL fragment. Revoking a link or publication takes effect on the next
visitor request.

Visitors open `/share/<publicationId>` without an account. The kernel publication renderer shows the
title, description, optional owner name, item count and the published items, plus an item page with
plain field values and related published items. Visitor queries run in a RyotQL publication scope
limited to the resolved items, system plugins and public client artifacts. Sources over 5,000 items,
deleted collections and missing or re-rendered saved views make a publication unavailable instead of
truncating it. Link exchanges are limited to ten per visitor address per minute, with the address
resolved exactly as Better Auth resolves it for sign-in rate limits. Owners preview in-app
through linkless sessions on web and native.

Backups export active publications whose source still exists, remap collection and saved-view
references on restore, and never carry links, so restored publications need new links. Accounts that
already have publications are not clean restore targets. V1 access links are not migrated.

Validation: `bun run check` passed 38 tasks. Root Turbo tests passed for contract (301), RyotQL
recipes (145), plugin client compiler (97), kernel renderers (83), Media (2,009), client (1,195) and
backend (2,819). The publications API file (3 tests), the publications browser file (share, visit,
item page, revoke) and the integrations browser file (3 tests) passed. Read-only DRY review findings
were addressed and the main-session cleanup is complete.

#### Order 19 acceptance — 2026-11-10

Ratings are stored on 0–100 and shown in the user's kernel `ratingScale` preference (100, 10, five
half-stars or a three-point smiley) on every rating surface, filters and browse values; plugins
read it through the `user-preferences` bridge capability and a shared preferences gate with retry,
and publication visitors get defaults. Media title tables show a **Your rating** column. Media has one `position` model (`episodes`, `chapters`
including fractional chapters with optional volume context, `volumes`). Anime and Manga reviews
can name a position; show, season, episode and podcast-episode reviews land on the child entity,
and season reviews appear in show activity and history. A review may name one completion,
progress or status record of its own entity through `consumptionEventId`; review rows say what
they are about, named records show **Reviewed**, the composer offers an **About** choice and
preselects a just-logged completion.

The kernel validates `event-id` references as same-user, existing, non-self targets, maintains an
`event_reference` index, and clears optional references in the same transaction when a target is
deleted directly, by a fold, by an entity cascade, by a user-data clear or by a merge. Event
references are top-level, optional, editable event properties only. Restore drops references to
events missing from the archive; merges keep IDs.

Watch and listen records can move to another episode of the same show or podcast; the session
policy recomputes `sessionEntityId` and both subjects refold, and reviews naming a moved record
lose that link. `consumedOn` is an ordered, case-insensitively unique list of up to ten sources
with a shared tag input, element-wise suggestions and fold unions. Progress records a start day,
an optional time writes an exact instant, and manga volume runs suggest the next volume, complete
at the volume total and report volumes separately in analytics.

The V1 migration maps `review_scale`, positional and season-only reviews, full
`providers_consumed_on` arrays, `seen.review_id` links (with `review-consumption-shared` and
`review-consumption-unresolved` anomalies) and integration-progress claims in the runtime key
format. Real V1 dumps (250 MB, 159 MB and 35 MB) migrated without abort and re-ran idempotently;
scale, position, season-review, source, link, reference-index and claim counts matched the source.
Validation found and fixed leftover anime positions on V1 show reviews.

Validation: `bun run check` passed 38 tasks; root Turbo tests passed for the 13 affected packages
(51 tasks); 51 affected API and browser e2e files passed, run one at a time. Read-only reviews of
the kernel and plugin changes were addressed and the main-session cleanup is complete.

### Approved follow-up ports — 2026-11-14

These are additions to the completed Orders 1–19, not reopened acceptance gates. The owner
approved them as required ports; both are implemented as of 2026-11-15.

| Order | Completion status | Feature to implement                                    | Depends on                                                             | Completion criteria                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----- | ----------------- | ------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 20    | Done (2026-11-15) | **Restore Analytics image export**                      | 16                                                                     | Add a usable **Save image** action that exports the displayed Analytics report as a PNG, with pending/error/retry feedback. Capture the selected report and displayed values; account backups and publication links do not replace this export. Cover the user action and generated image.                                                                                                                                                                      |
| 21    | Done (2026-11-15) | **Restore source-supported original-language metadata** | Existing movie/show provider population, migration and detail surfaces | Port original-language data only for TMDB and TVDB movies and shows, the V1 source/type combinations that populated it. Add the corresponding movie/show properties, provider mappings, reads and detail display; migrate nonblank retained V1 values for those combinations. Missing source values stay absent. Do not infer original language from interface/translation language, add placeholder values or extend the feature across unrelated media types. |

V1 evidence: `crates/frontend/app/routes/_dashboard.analytics.tsx` (**Save image**),
`crates/providers/{tmdb,tvdb}/src/{movies,shows}.rs` (`original_language`), and the Media detail
display in `crates/frontend/app/routes/_dashboard.media.item.$id._index.tsx`.

#### Order 20 acceptance — 2026-11-15

The active Media or Fitness Analytics report has a **Save image** action with pending, failure
and retry states. Shared UI primitives register the displayed metrics, formatted text, selections,
loaded table rows, notices, chart SVGs and colored legends in document order. Capture freezes those
values and the current theme without rerunning report queries or calculating a second set of metrics.
Changing the report invalidates a failed capture; an unchanged report can retry the captured image.
Text wraps to measured widths, and oversized images fail explicitly.

Report composition and PNG rendering live in `packages/plugin-ui-sdk`; the reusable action lives
in `packages/plugin-client-sdk`. Media and Fitness retain ownership of their metrics and report copy.
A generic, bounded `export-file` bridge action routes through the kernel's shared downloads service:
browser download or native cache/write/share/cleanup. The kernel has no domain-specific export path.
Only the selected, mounted report and its loaded rows are exported; partial-data captions and
processing/refresh notices remain part of the image. Modal drill-downs are outside that report scope.

#### Order 21 acceptance — 2026-11-15

Movie and show schemas have optional canonical `originalLanguage` properties. The four TMDB/TVDB
provider detail paths populate them only from the source's original-language field; blank/missing
values stay absent. Summary recipes and detail facts display the corresponding English language
name. Other media schemas have no new language property, and translation/interface settings are
not used as original-language evidence.

`packages/languages` owns the shared ISO catalog, canonical codes and names; neutral plugin-kit
and backend SDK entry points expose it to authored plugin sources. The backend registry and sandbox
load that catalog as a shared data module, rather than embedding a catalog in each provider script.
Media owns its strict property schema and provider-specific mappings, including TMDB's Cantonese
and No Language values. TVDB's translation-code conversion uses the same catalog.

The transactional `original-language-mapping.ts` migration maps nonblank retained V1 TMDB/TVDB
movie/show names before legacy tables are removed. Unknown or ambiguous retained names abort the
phase without partial writes or a completion marker. Successful completion is recorded atomically;
restarts preserve later edits. Matching canonical values do not advance content generations, while
changed values advance generations without rewriting entity timestamps or claiming full population.

Two real dumps completed the full migration: **747/747** and **30,407/30,407** original-language
values were retained, with no language values added outside the supported retained rows. Their
post-migration entity hashes (properties, content generations and timestamps) were unchanged on
migration-only restart. Both dumps supplied TMDB language values; a separate PostgreSQL acceptance
case covered TVDB, rollback/recovery, absent and unsupported data, source aliases, null and already
canonical properties, idempotence and edits after completion.

Validation for Orders 20–21: `bun run check` passed **41 tasks**, with no type errors across
**31 projects**. Root Turbo filtered test runs passed for all **13 affected packages** and their
required dependencies. After correcting the Movie/Show query and bootstrap fixtures for the new
selected field, the final focused Media run (`bun turbo --filter=@ryot-app/media-plugin test --only`)
passed **1,679 node tests and 431 DOM tests**.

Eight affected browser files passed: `analytics-image-export`, `reporting-charts`,
`media-analytics`, `fitness-analytics`, `fitness-analytics-interactions`, `fitness-measurements`,
`media-movie` and `plugin-device-drafts`. PNG acceptance checked actual downloads, file signatures,
decoding, dimensions, opacity and nontrivial image content for both domains in desktop/light and
compact/dark modes; generated images were also inspected for calendar labels and colored legends.
Native file tests cover generated-file write/share ordering and cleanup after success or failure.

The combined browser run passed 16/17 cases; the remaining Media PNG case failed during fixture
event creation with **Script capacity is busy; retry the save**, before export. The unchanged PNG
file then passed by itself for both domains. Capacity limits and fixture retries were not changed.
Read-only review findings were addressed and the main-session cleanup removed temporary export
logging/files, unused exports and a redundant provider guard.

### Approved Pro entitlement ports — 2026-11-15

The owner approved the Pro entitlement policy below after a feature audit of V1's server-key
checks, V1 client restrictions and current V2 gates, and chose credential-scoped programmable
access over registering every first-party query on 2026-11-15. Neither order keeps the replaced
`requiresProKey`, `getProAvailability`, `pro.isServerKeyValidated`, plugin `user-preferences`
bridge capability or per-module `pro-key-required` contracts.

| Order | Completion status | Feature to implement                            | Depends on | Completion criteria                                                                                                                                                                                                                                                                        |
| ----- | ----------------- | ----------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 22    | Done              | **Credential-scoped programmable query access** | —          | Inline RyotQL execution and description (`ExecutionSource` kind `inline`) require Pro for API keys and third-party OAuth clients. First-party Ryot web/native clients, and the plugin frames they host, keep inline execution. Ryo, MCP and Pages are gated as whole features by Order 23. |
| 23    | Done              | **Unified Pro entitlements**                    | 22         | Implement the [entitlement design](#entitlement-design) and gate every [agreed feature](#agreed-pro-features) with server enforcement, shared client presentation and the [expiry rule](#expiry-rule). Existing Integration, signal-schedule and Fitness gates move onto the shared model. |

#### Agreed Pro features

Already gated in V2 (move onto the shared model, no policy change): Jellyfin push, YouTube Music,
browser-extension, AniList and Spotify integrations; stale in-progress/on-hold nudges; Fitness
template create/edit and create-from-workout, exercise replacement, set notes, workout
image/video attachments, logger inline history and the prompt-for-rest-timer setting.

Newly gated:

| Feature                                                                                                                    | Enforcement point                                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Collection reordering                                                                                                      | `modules/collections/ordering-service.ts`; collection-detail renderer                                                                                                                                                                               |
| Personalized recommendations: Media home rail and Order 15 collection recommendations                                      | Media declared queries `latest-completion-suggestions` and `collection-recommendations` declare the entitlement and the client runs them by reference. Detail-page suggestion rails stay free.                                                      |
| Publications: create and republish                                                                                         | `modules/publications/service.ts`                                                                                                                                                                                                                   |
| Analytics ranges beyond Rolling 7/30 days and This/Previous week (90/365 days, months, years, all-time and custom are Pro) | `reportingRangeChoices` in `packages/contract/src/modules/analytics/reporting.ts` carry their entitlement; the shared `range` reporting parameter, kernel argument checks, `analytics-controls.tsx` and the analytics page clamp read the same data |
| Analytics image export                                                                                                     | The shared report-export action in `plugin-client-sdk`. Client-only by necessity: the image is rendered in the client and never reaches the server. The generic `export-file` bridge action stays ungated.                                          |
| More than one filter rule; date-operator filters                                                                           | `filterEntitlement` in `packages/contract/src/modules/filters/schemas.ts`; kernel request checks and the shared filter editor in `plugin-client-sdk/src/filters.tsx` read the same rules                                                            |
| Ryo: new turns and queued messages                                                                                         | `modules/assistant/service.ts`; history stays readable                                                                                                                                                                                              |
| MCP                                                                                                                        | `modules/mcp/service.ts` entry point                                                                                                                                                                                                                |
| Pages: drafts, compilation, publishing and write grants                                                                    | `modules/pages/authoring`                                                                                                                                                                                                                           |
| Private plugin install and update                                                                                          | Kernel plugin install service                                                                                                                                                                                                                       |
| Inline RyotQL execution through API keys or third-party OAuth clients                                                      | RyotQL execution and description. API keys stay free for declared, saved-view and page sources and for operations.                                                                                                                                  |

Deliberately free: template deletion, consumption-to-review links, manual time spent, collection
member fields, workspace/home selection and integration ownership sync. V1 restricted most of
these only in its client, and they are now core history or data-model behavior. V1 gates with no
V2 feature (recently-consumed highlight, collection/genre collages, hidden collections,
collaborators, workout media panel) need no action.

#### Entitlement design

1. **Contract.** `packages/contract/src/schema/entitlement.ts` defines the `Entitlement` schema
   (`"pro"`), `isEntitled`, and one shared `EntitlementRequired { reason: { entitlement, code } }`
   error that `AuthMiddleware` declares with status 402, so every endpoint can return it.
   `/system/config` reports `entitlements`. Integration providers, signal schedules, operations
   and declared queries take an optional `entitlement`; plugins only declare it, and the kernel
   dispatcher that owns each declaration enforces it.
2. **Kernel service.** `kernel/backend/src/platform/entitlements.ts` (`EntitlementService`) exposes
   `current`, `has` and `require`, backed by the Unkey verification that nothing else reads.
   Checks live in owning services (collections ordering, publications, assistant, MCP, page
   authoring, plugin installations, integrations, OAuth connections, signal schedules and RyotQL),
   not HTTP middleware, so HTTP, Ryo, MCP and Pages share them.
   `modules/plugins/operations/access.ts` decides demo protection and entitlement for plugin
   operations and the agent catalog; the catalog omits capabilities the account is not entitled to.
3. **Plugin backend.** Scripts read `host.getEntitlements()` and check it with `isEntitled` from
   `@ryot-app/plugin-backend-sdk/core`. Failing with `EntitlementRequiredError` crosses the sandbox
   as an `entitlement-required` boundary reason, and the operation dispatcher returns the shared
   error. Script checks are only for partial gates inside one operation, such as Fitness editor
   saves; Fitness no longer has a private `pro-required` result or `proAvailable` context field.
4. **Client.** The plugin bridge `account` capability returns entitlements and preferences together.
   `plugin-client-sdk` exposes `useEntitlement(entitlement)` and `useUserPreferences()` over one
   cached account query, reports `entitlement-required` failures and offers `isEntitlementRequired`.
   `plugin-ui-sdk` owns the Pro badge, `entitlementActionLabel`, `EntitlementNotice` and the
   required-feature copy. The kernel client loads entitlements with the authenticated route and
   shares them through `modules/entitlements/context.tsx`; its error copy for Ryo, Pages, plugin
   management and publications uses `isEntitlementRequiredError`.
5. **Declarative read gates.** Reporting range presets carry entitlements in their static choices
   and imply the `rangeKind` and offset arguments they stand for, so documents stay compact and
   clients cannot widen a free preset. Filter rules are gated by one contract function. The kernel
   checks both on every user-facing request, while published Pages and saved views keep serving.
   A first-party client token reused to send a hand-written inline query is outside this boundary,
   as is modifying the self-hosted server.

Registering every first-party query so the server executes only known documents was considered
and deferred: about 85 client recipes are built at runtime from collection schemas, browse
schemas or resolved plugin identities and would first need redesign as parameterized documents.
It may be scheduled later as an independent hardening order; Order 22's credential check remains
required either way.

#### Expiry rule

Entitlements are evaluated when an action or background run happens. When a key expires, new Pro
actions and Pro background production stop; existing data is untouched. Collection order,
publications and published Pages keep serving; installed private plugins keep running but cannot
be installed or updated; Ryo history stays readable but new turns are refused; MCP requests are
refused; Pro integrations pause as they do today.

### Differences that need a decision, not an automatic implementation slot

Keeping V2's redesigns does not settle every individual behavior. Before adding any of the
following, choose **implement**, **accept the V2 behavior**, or **exclude**, and record the
choice beside the gap. Only an approved capability enters the numbered backlog.

| Difference                                                                                                                                                                 | Recommended treatment / decision point                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Automatic library-reason recomputation and default smart-collection edits                                                                                                  | Closed as intentional redesign under the agreed policy. Do not implement; explicit removal, live state and explicit monitoring are the replacement.                                                                                                                                                                              |
| Exact V1 recommendation sampling, enabled-lot gates and global fallback                                                                                                    | Keep current home selection. Decide whether a separate explicit recommendation preference is needed; hiding a navigation view must not silently become a processing permission.                                                                                                                                                  |
| Rating scales, positional reviews, consumption-to-review links, episode retargeting, multi-source consumption, dated/manual-time progress and manga volume-only next-entry | **Done** as Order 19 (2026-11-10); the [Order 19 acceptance record](#order-19-acceptance--2026-11-10) records the shipped behavior and decisions. Review visibility stays excluded; Fitness notes stay text-required notes sharing the rating scale; batch episode logs take no time spent; retargeting stays within one parent. |
| Learned collection string choices and standalone genre pages                                                                                                               | Excluded from further porting by the owner on 2026-11-10; keep explicit choices and existing genre pickers/filters.                                                                                                                                                                                                              |
| Broader exercise merge and `exclude_from_analytics`                                                                                                                        | Provider-source merging is implemented by the 2026-11-10 follow-up. The owner declined porting `exclude_from_analytics`. Keep same-kind/ownership protections; do not change recorded units/kinds or restore destructive workout replay. An exclusion preference is not required merely because V1 stored one.                   |
| Same-time import ordering, association-only imports and old Generic JSON files                                                                                             | Keep source-order/dependency-safe V2 processing unless a concrete correctness case requires a change in row 1. Decide direct old-file conversion separately; do not reinstate the removed sink or old backup format.                                                                                                             |
| V1 display/dashboard/per-provider-language preferences                                                                                                                     | Excluded from further porting by the owner on 2026-11-10. Keep workspace/home, current language and plugin-owned settings; row 11 added the Media upcoming days-ahead and one-per-title settings, not a wholesale preference-schema port.                                                                                        |
| S3 prefix/custom metadata helpers, bucket probe, URL expiries and operator configuration knobs                                                                             | Excluded from this port by the owner on 2026-11-10; old export internals, token settings and startup knobs do not block this roadmap.                                                                                                                                                                                            |
| Media trailers/videos                                                                                                                                                      | **Excluded** by the owner on 2026-11-14. Do not port the V1 Media video tab, provider trailers or Media video fields. Fitness video attachments remain a separate implemented capability.                                                                                                                                        |
| Analytics PNG export                                                                                                                                                       | **Done** as Order 20 (2026-11-15); see its acceptance record.                                                                                                                                                                                                                                                                    |
| Original-language metadata                                                                                                                                                 | **Done** as Order 21 (2026-11-15), limited to TMDB/TVDB movies and shows with actual source data; no blanket media implementation.                                                                                                                                                                                               |
| Pro entitlement parity                                                                                                                                                     | **Decided** by the owner on 2026-11-15: approved as Orders 22–23; see [approved Pro entitlement ports](#approved-pro-entitlement-ports--2026-11-15).                                                                                                                                                                             |
| Media consumed during a workout                                                                                                                                            | Excluded by the owner on 2026-11-10; no current equivalent for the V1 workout-detail panel.                                                                                                                                                                                                                                      |
| Public sharing, collaborators, review visibility/comments/likes                                                                                                            | Read-only public sharing of collections and saved views ships as Order 18 publications. Collaborators, shared editing, review visibility, comments and likes remain excluded; restoring them would be a separate product/security scope.                                                                                         |

### Unverified migration follow-up

The Media README previously tracked a separate audit of the existing lifecycle replay's reopening
and run-boundary behavior. That audit remains unverified; the historical acceptance records
do not establish that it was completed. This reminder records no confirmed defect and does not
change the documented restore/import semantics.

### Exercise merge follow-up — 2026-11-10

The owner approved provider-source exercise merging and declined the other proposed ports.
The exercise menu and operation accept visible custom or provider-backed sources of the same
kind. The caller's history, notes, collection memberships and template references move; shared
source metadata and other users' data remain intact. Same-entity/missing/kind-mismatch refusals,
active-draft blocking and retry-to-complete semantics remain. The obsolete custom-only refusal
and source-owner query field were removed.

Validation: affected Fitness/e2e checks passed 34 Turbo tasks before tests. Final `bun run check`
passed 38 tasks and type checks across 30 projects. Root Turbo tests for Fitness and its required
dependencies passed 47 tasks. The focused `src/browser/fitness-exercise.test.ts` run passed all
8 cases, including custom/global-source merges, moved history/records/templates, unchanged source
metadata and another user's retained history. Read-only review and scoped main-session cleanup
are complete; no other port feature was implemented.

### Per-feature completion gate

For each accepted feature, update the owning contract/declaration, service or plugin script,
read recipe, client and relevant documentation together. Cover ownership, demo restrictions,
stale writes, replay/restart and failure outcomes where applicable. Make affected checks pass
before affected tests; use focused browser/API coverage for the actual user flow. Follow the
repository's final validation requirements for code changes. Update this inventory and close
the numbered item only when those results and the accepted behavior are recorded.

### Phase 1, Order 1 — History-correction acceptance

Historical implementation and validation record: the checkpoint/continuation machinery and
owners described here were superseded by `fold.media-history`. The correction behavior is retained;
see [current history and record processing](#current-history-and-record-processing).

Accepted behavior: corrections repair automatic completions without removing independent explicit
records. Editing an automatic completion makes it explicit; deleting it suppresses that occurrence
without deleting supporting activity. Later independent repeats can complete again. Corrections
remain silent, library membership and monitoring remain unchanged, and later provider changes do
not rewrite the episode inventory or positional total retained for a past completion. Automatic
records retain source-order keys so same-time creation and repair cannot change lifecycle ordering.
No compatibility path is added.

Owners: `packages/contract/src/modules/mutations/user-command.ts`, kernel event revision reads and
atomic user-command baseline checks, `plugins/media/shared/{history-correction,lifecycle-expressions}.ts`,
`plugins/media/backend/{contracts/history-correction-recipes,automations/history-correction,automations/media-history-correction.sandbox,automations/reconcile-media-history.sandbox}.ts`,
Media manifest declarations, and the existing activity editor/delete menus. Jellyfin skips
correction-created completions. User documentation: `apps/docs/src/concepts/history-correction.md`.

Validation on **2026-10-26**:

- Repository-wide `bun run check` passed after fresh migration-baseline generation.
- Focused kernel durable-work, user-command, revision-guard, event, RyotQL, backup, and boot suites:
  **176 tests passed** across ten files. Coverage includes atomic rejection, independent source/evidence
  drift, unchanged root saves, cascades, retirement, replay, retained pins, and lock-order regression.
- Contract tests: **283 passed**; backend SDK tests: **104 passed**; compiler execution tests:
  **21 passed**; focused sandbox bridge/runner tests: **47 passed**.
- Full Media run: **1,685 tests passed** across 231 files. Subsequent focused worker, continuation,
  recipe, and status/history UI tests: **27 passed**, including 3,000-source and 3,000-episode cases.
- API correction and recovery suites: **7 passed**, including concurrent parent captures, independent
  explicit records, overrides, suppression, repeats, tied timestamps, retained provider inventories,
  committed continuation recovery after a server restart, and idempotent explicit retry.
- Existing API automation, episodic-lifecycle, and activity-log suites: **34 passed** across their latest
  runs. Repeated-completion assertions now wait for derived work, not unrelated library-admission rows.
- Both shipped bundles build under unchanged limits; documentation generation passed with no generated
  configuration-reference changes. The baseline is `20261026082705_parched_stardust`.
- Main-session review and cleanup are complete. Post-baseline API/browser acceptance passed **45 of
  47 tests**, including all **6 browser tests**. Concurrent parent capture and restart recovery reached
  the 180-second test limit while repository tests also ran; server logs contain no error entries.
  The isolated correction/recovery rerun passed all **7 tests**, including both timed-out cases,
  without timeout changes. The repository test run found two stale field/trigger inventory expectations;
  both are corrected, with **46 focused tests passed**. Final repository-wide `bun run check` passed
  across **30 projects / 7,406 files**, followed by `bun turbo --filter='!@ryot-app/e2e' test`:
  **51 successful tasks**, with no failures. All selected API/browser cases passed across these runs.

The owner approved generic logical event ordering, normalized event-backed evidence, scalar scope
revisions, and durable atomic correction steps with visible pending/failed state. A per-subject
inventory fingerprint prevents mixed inventories across provider changes. The worker
uses event-backed evidence and persists progress after bounded steps. Repeated stale-write conflicts
yield to a fresh durable continuation. Status reads handle multiple historical and active work rows.
No truncation, limit increase, compatibility path, or serialization bypass is added. Final validation
is complete; this item is **Done**.

Checkpoint steps no longer mutate the library entity: its unchanged save uses the existing no-op
persistence behavior.

#### Liveness follow-up

The owner approved removing the plugin-wide and library-wide commit guards that let unrelated writes
and other subjects' corrections stale every step. Changes:

- Kernel background work serializes jobs per `(userId, pluginId, purpose, scope)`: dispatch claims the
  oldest queued job under an advisory lock only when none is running, fails a running job whose
  workflow wrapper expired, and hands the scope to its next job when a job settles. Recovery selects
  running heads and one oldest queued job per idle scope, so queued rows cannot crowd out heads. The
  per-job `recover()` call is gone from the workflow body.
- The kernel `dataBaseline` command field, the `data_revision` table and triggers, the `dataRevision`
  RyotQL table, and `DataRevisions` are removed. The migration baseline is regenerated as
  `20261026132345_broken_mattie_franklin`; its only semantic changes are the dropped table and the
  `purpose` column added to `background_work_scope_idx` (drizzle-kit also reorders the `purpose` and
  `current_job_id` column declarations).
- Media drops the library event-scope baseline and replaces the revision checks with a per-subject
  inventory fingerprint (`correctionInventoryFingerprintRecipe`) stored as `inventory` on the
  checkpoint. Audit, prune, and sweep process up to 25 records per step.
- Conflict requeues are capped at ten consecutive no-progress continuations (`conflictBase` and
  `conflictAttempt`); a committed step resets the count, and a capped job fails.

Validation on **2026-10-26** (before repository-wide checks):

- Kernel backend: **2,775 tests passed** across 327 files, including eight new scope-serialization,
  handoff, expiry, recovery-crowding, and concurrent-claim cases. Contract: **283**; backend SDK:
  **104**; RyotQL: **37**; full Media: **1,700 tests passed** across 232 files, including conflict-cap
  chains, fingerprint reset cases, and 25-record audit, prune, and sweep pages with revision prediction.
- New API suite `history-correction-liveness.test.ts`: **5 passed** (60-subject fan-out with a second
  wave mid-run, overlapping chains with a concurrent Retry, a multi-page snapshot under unrelated
  provider writes, batched audit revision prediction, and fingerprint changes after real episode,
  season, show, link-add, and link-remove writes). Existing history-correction (**6**), recovery
  (**1**), episodic-lifecycle (**6**), automations (**15**), and activity-log (**13**) suites still pass.
- After cleanup and DRY consolidation (shared scope-key helpers, correction request builders, and a
  shared e2e correction fixture): repository-wide `bun run check` and
  `bun turbo --filter='!@ryot-app/e2e' test` (**51 of 51 tasks**) passed, and the six suites above passed
  again. An independent outcome review confirmed the change.
- Not covered by an API test: cap failure followed by Retry. The status recipe is unchanged, and its
  failed/Retry path is covered by recipe, operation, client, and recovery tests.

### Phase 1, Order 2 — Custom entity editing acceptance

Historical acceptance record: the custom episode and incoming-credit work described below as
remaining in row 7 has shipped; see the Order 7 completion record.

Accepted behavior: owned custom media, people, companies, and groups expose **Edit** and use the
shared editor's update mode. Provider-owned entities remain read-only. Saves retain declared
fields, nested values, assets, incoming links, and untouched outgoing links. Updates compare the
loaded entity and outgoing relationship baselines, including empty groups, so stale edits cannot
silently replace newer links. Identical retries retain their command identity and replay receipts.

API-source custom-media creates and updates derive a missing publish year from a valid full
publish date. Explicit years remain unchanged when dates change; year-only metadata is allowed.
Duplicate actions are deferred. Custom season/episode authoring and new incoming association
controls remain in row 7; removed-asset collection remains in row 9. No compatibility path is added.

Owners: `packages/contract/src/modules/entities/editor.ts`,
`kernel/backend/src/modules/entities/editor/service.ts`, the shared SDK entity editor,
`plugins/media/shared/{media-entity-editors,media-recipes}.ts`,
`plugins/media/client/entity-editor`, and
`plugins/media/backend/automations/custom-publish-year-policy.sandbox.ts`.
User documentation: `apps/docs/src/guides/custom-media.md`.

Validation on **2026-10-26**, after affected checks passed:

- Contract tests: **283 passed**; shared SDK editor tests: **14 passed**; backend editor tests:
  **20 passed**, including stale link additions/changes/deletions, concurrent drift, retries,
  ownership, atomic saves, immutable fields, and preserved incoming/unlisted links.
- Isolated Media client/recipe/manifest/policy tests: **578 passed** across 65 files.
- `e2e/src/api/plugins/media/custom-entity-editor.test.ts`: **2 passed**, covering year derivation,
  explicit-year preservation, stale snapshots/links, foreign ownership, and replayed updates.
- `e2e/src/browser/media-custom-entity.test.ts`: **6 passed**, covering create/edit entry points,
  retained/removed genres, nested show fields, managed images, and person/company/group editing.
- Repository `bun run check`: passed in an isolated worktree based on `1e2fff0fbc` plus this item's
  changes. Media/Fitness bundles built successfully; docs configuration generation passed with no
  generated reference changes. Review and the scoped cleanup pass found no remaining blockers.

Isolation excluded concurrent history work without changing it. Repository-wide test suites were
omitted at the owner's request; only the affected e2e files ran. The accepted edit-only scope is **Done**.

### Phase 1, Order 3 — Rating-only review acceptance

Accepted behavior: one private `review` event can contain a finite 0–100 rating, trimmed
nonblank text, or both. Zero and decimal ratings are valid. Missing content is omitted from
stored properties. Removing text also removes its spoiler flag; removing both fields is
rejected, with deletion kept separate. The **Rate or review** composer puts the rating first
and shows spoiler controls only with text. Existing imported positional fields survive edits.
Ownership, demo protection, stale-update snapshots, replay safety, and persistent library
membership remain unchanged. Alternate rating scales shipped separately in Order 19.

Owners: `plugins/media/shared/media-review-operations.ts`, the Media review create/update/delete
operations, `shared/media-recipes.ts` review selections, and `client/media/{review,activity-rows,activity-row-menu}.tsx`.
No kernel schema change or compatibility path is needed.

Validation on **2026-10-26**, in an isolated worktree based on `4d334567d9` plus these changes:

- Media and e2e package `bun run check`: passed.
- Repository `bun run check`: passed in the isolated worktree.
- Focused Media operation/composer/row-menu/entry-point tests: **114 passed** across seven files.
- `e2e/src/api/plugins/media/reviews.test.ts`: **3 passed**, covering concurrent creation and
  replayed edits/deletes, stale edits, imported records, content transitions, invalid content,
  ownership, and retained library history.
- `e2e/src/browser/{media-reviews,media-movie}.test.ts`: **7 passed**, including rating-only
  create/read/edit/delete, empty-edit rejection, and existing Movie logging entry points.

### Phase 1, Order 4 — Explicit provider refresh acceptance

Accepted behavior: Media detail screens offer **Refresh provider data** for eligible provider roots,
including media, people, companies and groups. Full population refreshes the root, its children and
declared related groups, not the recursive graph. Saved data stays readable during work and after
failure. User history, annotations, collection/library membership, ownership and monitoring choices
remain unchanged; existing provider-change detectors and notifications still run.

`POST /entities/:entityId/enrichment` takes `operation`, `action` and an immutable `idempotencyKey`,
and returns `enrichmentRequestId`. The SDK and bridge use `requestEnrichment`; the old failure-only
endpoint and capability are removed. Transport retries retain the submission identity, completed
submissions replay, and queued/running/retrying states remain visible through watches and polling.

All population callers share admission. Compatible work coalesces across users; incompatible work
queues. Limits are eight running owners, 1,000 active requester rows globally and 50 per user.
Successful manual refreshes have a one-minute cooldown. Request/attempt fences reject late writes;
bounded deterministic execution IDs keep paged retries within existing workflow-store limits.

Manual refresh also refreshes the caller's current-language translation when canonical content is
unchanged, not every language. Canonical-generation and same-generation supersession guards reject
stale overlays. Translation admission failure is visible and retryable without invalidating canonical
success. `providerCheckedAt` retains the last successful details check, including unchanged responses;
related completion is separate. Unmonitored successful data refreshes only on request; monitoring
remains automatic. Future release delivery must refresh or defer stale candidates under a declared
freshness window and require completed inventory where needed. No daily partial reset or alerts are added.

Owners: kernel entity enrichment, provider population and localization; contract entity schemas;
client bridge/SDK; Media detail controls and summary recipes. Generated migration:
`kernel/backend/src/drizzle/20261028091824_mixed_viper/`. No user guide was added, as requested.

Validation on **2026-10-27**:

- Affected package checks passed before tests. Post-cleanup focused kernel suites: **271 tests**
  across 35 files; full client SDK suite: **254 tests** across 24 files. Full Media suite:
  **1,703 tests** across 232 files.
- Selected API/browser suites: **19 tests passed** across provider refresh, paged related retry,
  population failure, translation and Movie detail files. Both shipped plugins and the client built.
- The full test run found one stale approved-field expectation for `providerCheckedAt`; it was fixed,
  and all **39 validator tests** passed. No test timeout or workflow-storage limit was raised.
- Final repository `bun run check`: passed across **30 projects / 7,429 files**. Then
  `bun turbo --filter='!@ryot-app/e2e' test`: **51 successful tasks**, no failures.
- Main-session review and scoped cleanup are complete. Duplicate SDK types and an unused request
  patch field were removed; no compatibility path or type-checker bypass was added. This item is **Done**.

### Phase 1, Order 5 — Collection ordering acceptance

Accepted behavior: collection detail offers **Reorder members** with immediate saves, shared
pointer/keyboard handles and bridged haptics. Reorder mode is unfiltered. Start/end actions span
unloaded pages; moves at a loaded boundary use actual server-side neighbors. Returning to normal
browsing loads a fresh member query. New members still prepend, member-field edits preserve order,
and rank changes do not manufacture collection add/remove events or domain hooks.

The canonical move command carries an expected collection revision and immutable submission
identity/time. Ownership, move/rebalance and replay receipt commit atomically. Completed requests
replay before newer-revision checks; changed input with the same identity conflicts. Transport and
malformed-response retries retain the original submission. Stale moves and continuation pages offer
reload rather than silently mixing orders.

Dump research rejected consecutive-position range shifting: collections reach **28,179** members.
The shared relationship writer uses sparse safe-integer ranks with an initial `2^32` spacing,
indexed rank/member-ID reads, and collection-scoped locking. Gap exhaustion first respaces up to
128 neighbors on each side; a fully dense window uses one set-based collection-wide respace without
loading that collection into application memory. Inserts, updates, removals, merges and cascading
deletions share the invariant. V1 conversion assigns spaced integers in legacy order; no decimal
fallback, compatibility path, protocol-version change or background compaction job is added.

Owners: collection contract/routes and `CollectionOrderingService`, relationship rank persistence,
entity deletion locks and collection-revision trigger, RyotQL catalog/collection recipes, client
bridge/SDK and collection renderer. Haptic requests are owner-neutral through the existing device
capability; other device actions retain plugin ownership checks. User documentation:
`apps/docs/src/concepts/collections.md`. Migration:
`kernel/backend/src/drizzle/20261028091824_mixed_viper/` (collection order trigger:
`kernel/backend/src/platform/db/collection-order.ts`).

Validation on **2026-10-27**:

- Affected package checks passed before tests. Collection backend suites: **48 passed**, including
  repeated tight-gap moves, local/full respacing, concurrent adds/moves, replay, stale input,
  ownership, metadata preservation and deletion revisions. Renderer suites: **50 passed**;
  collection recipes: **20 passed**. Broader entity/editor/user-data/relationship suites:
  **142 passed** across five files.
- API/browser acceptance: **23 passed** across collection ordering, existing collection commands
  and collection detail, then **23 passed again** after review and cleanup. The final browser case
  checks normal browse order after leaving reorder mode.
- Full migration-only validation and restart passed for `tmp/file.sql` and `tmp/file2.sql` in
  isolated local PostgreSQL, Redis and S3 resources. All **28,464** and **100,289** memberships retain
  complete per-collection ordered-ID hashes and counts; ranks are valid/unique and revisions match
  membership counts after restart. Automation history, enrichment requests and translations remain
  empty; content generations and environment configuration revisions pass their checks. The larger
  dump reports **103 unresolved asset locators** with the available asset cache; locators are retained.
  Other reports are documented legacy-data anomalies, not ordering errors. This is not a claim that
  every migration mapping or external provider was re-audited.
- Both shipped plugins, kernel renderers and the client built. Main-session review and cleanup are
  complete; redundant bridge dispatch, query state and fixture layers were removed. Disposable
  validation resources were removed without changing the working database, Redis DB 0, local `ryot`
  bucket, original dumps or cached source assets. Repository-wide `bun run check` passed:
  **38 successful tasks**, **30 projects / 7,482 files**. The docs production build passed.
  The first full test run found three stale field/trigger inventory expectations; those are updated,
  with all **47 focused tests passed**. Final repository `bun run check` passed again, followed by
  `bun turbo --filter='!@ryot-app/e2e' test`: **51 successful tasks**, no failures. No timeout or
  capacity limit was raised. This item is **Done**.

### Phase 1, Order 6 — Everyday library and collection browsing acceptance

Historical implementation and validation record: `fold.media-history` now produces library
summaries. The earlier processor, hook-driven reconciliation and read-freshness description below
are superseded by [current history and record processing](#current-history-and-record-processing).

Accepted behavior: plugin entity schemas declare their filters and sorts in `browse.fields`;
entity-browser saved views no longer carry `filterFields` or `sortChoices`. Each sortable field
declares a neutral label, default direction, and human-readable labels for both directions. The entity
browser and collection detail build filters, sorts, search, counts and every page from those
declarations. The browser shows a **Sort by** field selector and a separate direction button; changing
fields applies the new field's default direction, while reselecting the current field preserves its
direction. Fields with the same plugin and key merge across schemas; keys from different plugins stay
separate. A member whose schema does not declare a field never matches its filter and sorts last.
Sorts offer both labelled directions, nulls last, with the entity ID as the final ascending tiebreaker.
Name defaults to ascending; shipped count, rating and date sorts default to descending. The
**Default order** choice retains the full source query order, and **Collection order** retains
manual ranks; direction is disabled for both. Every browser has a Name sort and the Collections
filter; collection detail offers a Date added filter and a Date added to collection sort, distinct
from the Date added to library browse sort, and its reorder mode stays unfiltered. "Is empty" and "is not empty"
read "is not set" and "is set". There is no random sort and no V1 filter preset.

Media titles filter by Status (cycle-aware, including Caught up for shows and podcasts), Times
completed, Your rating, Last completed, Recent activity (the default sort), Release date, Date added
to library, Source, Provider rating, Owned and Monitored, plus the existing year, genre and adult
filters. People, companies and groups add Source, Your rating, Birth date, Founded year, Credits and
Parts. Fitness exercises add Last performed and Times performed beside the existing exercise
filters; workout templates sort by Created and Name.

Per-title user data comes from a kernel-generic relationship projection on `in-media-library`, not
from relationship properties. The Media processor reuses the lifecycle expressions, so state
semantics are unchanged; Media hooks request recomputation after history, review, list-state,
membership, merge/clear, import and provider inventory changes. Reconciliation fills missing or
stale summaries after startup, restore or plugin upgrade, and backups exclude them. Reads gate on
the current plugin revision, configuration and a ready installation; a stale summary reads null
until reprocessed. The processor reads only entity IDs and schema slugs before computing summaries,
so batches of shows stay within the sandbox query result limit. Install validation rejects browse
fields whose expression kind does not match their type or whose shared key differs between schemas.

Owners: relationship projection contract, storage, processing and RyotQL fields
(`kernel/backend/src/modules/relationships/README.md`), browse contract and definition validation,
`packages/ryotql-recipes` browse/filter/sort compilation, kernel renderers, Media `browse.ts` and
library summary, Fitness `browse.ts`. User documentation: `apps/docs/src/concepts/collections.md`
and the plugin-kit **Browse Fields** section. Migration runbook: `apps/server/src/migrations/README.md`.

Validation on **2026-10-28**:

- Affected package checks passed before tests. Browse validation, recipe, renderer, relationship
  projection and Media summary suites pass. API/browser acceptance passed **77 tests** across 12 affected files, including a
  new All Movies case that filters by status and sorts by rating.
- Migration-only then normal startup passed for `tmp/file.sql` and `tmp/file2.sql`. All **28,393**
  and **38,996** library summaries of enabled accounts are ready and equal live computation; a
  restart changes no summary revision and starts no projection work. Disabled accounts run no
  plugin work, so file2's **42,467** memberships of 112 disabled accounts stay unsummarized. On
  file2 the first run exposed processor batches over the 1 MiB result limit for 17 users; the
  processor now reads only IDs and schema slugs.
- Warm query times through the shipped recipes for the two largest enabled file2 libraries: movies,
  books and their largest collections (up to 14.7k members) take **2–192 ms** for every filter, sort
  and count. file.sql's 28,179-member collection opens in 5–8 ms, filters by Status in 97 ms and
  takes 287–582 ms for the other filters and sorts. Small definition tables are not auto-analyzed,
  so a fresh dump can plan the Source filter badly (3.7 s) until `ANALYZE` (587 ms). All Shows'
  default order and In progress filter take **0.7–1.0 s**; filtering and sorting take about 100 ms
  and the rest is existing per-row episode-progress card fields. This cost is accepted.
- Main-session review findings were fixed: unloaded member types keep their schema condition, and
  sort-only fields sharing a key must sort the same kind. Cleanup removed redundant comments and
  helpers. Repository-wide `bun run check`: **38 successful tasks**, **30 projects / 7,636 files**. `bun turbo --filter='!@ryot-app/e2e'
test`: **51 successful tasks**, no failures. No compatibility path, version change or type-checker bypass was added. This
  item is **Done**.

### Phase 1, Order 7 — Custom relationship and episodic authoring completion record

Shipped scope: owner-only Media editors create and edit custom show seasons/episodes and podcast
episodes under fixed parents. Season numbers remain immutable after creation. Deletion refuses
history-bearing children and seasons with remaining episodes; provider-owned inventories stay
read-only. Media and credit-bearing group editors edit incoming person/company credits, including
ordering and declared credit fields; group editors manage their members.

Implementation and coverage are preserved in the Order 7 commits `89ae5e2ca7`, `ec65b42808`,
`8fbeee159c`, `7113079613`, `ec83fbe076` and `18a8da2554` (2026-10-18). The last commit records
completion and documents the shipped behavior. Owners are the kernel entity editor and relationship
services, `plugins/media/shared/media-entity-editors.ts` and the Media entity/episode editors.
User documentation: `apps/docs/src/guides/custom-media.md`.

Validation evidence reconciled on **2026-11-14**: the existing API suites
`e2e/src/api/plugins/media/{custom-entity-editor,custom-episodic-authoring}.test.ts` cover
media-side credits, fixed-parent authoring, ownership, stale writes and deletion protections;
`e2e/src/browser/media-custom-entity.test.ts` includes authoring/tracking/protection of custom
seasons and episodes. Kernel editor and relationship suites cover shared authority and stale-write
behavior. The cited commits do not preserve execution commands or pass counts, so those historical
results cannot be reconstructed here. No application checks or tests were rerun for this
documentation update.
The existing **Done** implementation status is retained with that evidence limitation explicit.

### Phase 1 Order 8 acceptance — Media removal and merge

Historical implementation and validation record: current merges preserve and absorb subject fold
state instead of using the temporary correction checkpoints described below. See
[current history and record processing](#current-history-and-record-processing).

Media detail screens expose **Your data** with confirmed **Remove from library** and
**Merge my data into…** actions. Removal and clear are one destructive operation. Metadata,
provider inventories and custom structural links remain. There are no tombstones or integration
exclusions; ordinary writers may restore data after removal.

The generic `EntityUserDataService` owns HTTP and sandbox commands. Media declares relationship,
child and correction-evidence scopes through its manifest. Scope checks include detached historical
children. Merge preserves explicit events without heuristic deduplication, combines memberships,
keeps destination conflict values, transfers source-only fields, rewrites typed evidence references,
and resets temporary correction checkpoints and coverage. Missing or ambiguous child matches reject
before writes with actionable errors. Submission identities and timestamps remain immutable on retry.

Validation on **2026-10-27**:

- Focused kernel suites: **124 tests** across seven files; backup reference suites: **8 tests**.
  Focused Media suites: **31 tests**; shared client-page/navigation suites: **48 tests**.
  The sandbox TypeScript suites passed **226 tests**, including typed user-data failure preservation.
- Affected API suites passed **22 tests** across Media user data, generic entity user data, demo access
  and Fitness exercise merge. Browser acceptance passed **3 tests** for cancel/confirm removal,
  same-schema merge/navigation, and a visible episodic mapping refusal without partial writes.
  The final Media API/browser run used one worker; no timeout or capacity limit was raised.
- Final repository `bun run check`: **38 successful tasks**, **30 projects / 7,474 files**.
  Then `bun turbo --filter='!@ryot-app/e2e' test --concurrency=1`: **51 successful tasks**, no failures.
- DRY and cleanup passes share commit/replay, host command setup, HTTP fixture submissions and
  client-page picker/collection wiring. Redundant schema tests, a single-use wrapper and temporary
  diagnostics were removed. No compatibility path, migration, version change or type-checker bypass
  was added. This item is **Done**.

### Phase 2 Order 9 acceptance — Managed asset collection

Clients no longer delete permanent uploads. The `uploads/cleanup` endpoint, the bridge `cleanup`
upload action, the SDK `uploads.cleanup` method and the editor, schema-form and workout-draft upload
tracking that fed them are removed. `managed_asset.check_after` defaults to 24 hours after
registration. The frequent `managed-asset-collection` cron takes due rows in bounded batches and
locks each owner's due rows with `SKIP LOCKED`. A row that a writer has share-locked is skipped
until the next run. One set-based query per batch finds referenced locators across the existing
reference sources. Referenced rows are deferred 24 hours. Unreferenced rows are retired; the object is
then deleted and the row removed, so a content-addressed key can be registered again. A failed
object deletion leaves the retired row for the next run, and a save racing a retirement is rejected
by the existing reference lock. Removed or replaced saved assets, cancelled uploads and abandoned
uploads disappear within about 48 hours. An editor or workout draft left unsaved for more than
24 hours after an upload must upload the file again.

Validation on **2026-10-28**:

- Focused kernel suites: **258 tests** across 22 asset, backup, script-host and domain-write files,
  including collector deletion, deferral, retry, skipped in-flight writers and batched reference
  lookup. Affected package suites passed: contract **283**, plugin-client-contract **52**,
  plugin-client-sdk **256**, kernel client **1,186**, Fitness **565**, fixture **18**.
- Affected e2e files `api/kernel/uploads/uploads.test.ts` and `browser/client-plugin.test.ts`:
  **15 tests** passed.
- Final repository `bun run check`: **38 successful tasks**, **30 projects / 7,491 files**. Then
  `bun turbo --filter='!@ryot-app/e2e' test`: **51 successful tasks**. A first run that overlapped
  the e2e browser run had four Fitness DOM `waitFor` misses; the rerun passed without changes.
- One additive migration adds `check_after` and two partial indexes. No compatibility path, version
  change or type-checker bypass was added. This item is **Done**.

### Phase 3 Order 11 acceptance — Upcoming feed

Historical implementation and validation record: the query window now uses the server clock and
account reporting timezone, rather than the viewer-device window described below. The typed
`daysAhead` argument bounds reporting-zone calendar days for date-only releases and anime instants.
Client tile captions still group instants by device-local day. See
`plugins/media/shared/upcoming-recipes.ts` and `plugins/media/client/home/upcoming-rail.tsx`.

Accepted behavior: the Media home **Upcoming** rail replaces "Airing soon". One Media
`upcomingRecipe` replaces the separate show and anime airing recipes and reads four sources: unwatched
regular show and podcast episodes of in-progress, caught-up or monitored titles; anime airings after
the latest watched episode for in-progress or monitored anime; and monitored, incomplete flat releases,
including anime premieres. Lifecycle states come from the stored library summary. Show/podcast/release
dates use the viewer's local days; anime airings use instants from local midnight, and the provider's
UTC-midnight premiere entry is left to the release source, matching Calendar. Undated items never
appear, and stored dates are displayed without provider-freshness deferral, which remains a delivery
rule (rows 13–14). Calendar stays query-based with no nightly table.

Media user settings **Upcoming days ahead** (`upcomingDaysAhead`, default 14, 1–365) and **One
upcoming entry per title** (`upcomingOnePerTitle`, default on) control the window and deduplication.
The rail always shows the soonest 20 in the window, so V1's alternative "next N items" mode is not
kept as a second control. With one entry per title, each title keeps its soonest item across sources
and shows "+N more" for the rest of its window; otherwise every episode or release is its own tile.

Owners: `plugins/media/shared/{upcoming-recipes,upcoming-settings}.ts`, Media `userSettingsSchema`,
`client/home/upcoming-rail.tsx`.

Validation on **2026-10-29**:

- Media and e2e package checks passed before tests. Media unit/DOM tests cover document validation,
  source normalization, settings parsing, the manifest settings, rail artwork, cross-source local-day
  merging and midnight recaptioning, per-title deduplication, the off mode, and the settings-driven
  window.
- E2E: `api/plugins/media/upcoming-recipes.test.ts` passed (2), against real summaries: followed and
  monitored shows/podcasts at their soonest unwatched episode with window totals and the off mode;
  anime after the watched episode, premiere routing to releases, and monitored-only releases inside
  the window. It replaces `airing-recipes.test.ts` and `anime-airing-schedule.test.ts`.
- Final repository `bun run check`: **38 successful tasks**, **30 projects / 7,967 files**. Then
  `bun turbo --filter='!@ryot-app/e2e' test`: **51 successful tasks**.

### Phase 3 Order 14 acceptance — Signal schedules, stale progress and available episodes

Accepted behavior: plugins declare **signal schedules**, the single mechanism for date-driven
notifications; Calendar sources are display-only again. A schedule is a RyotQL row query over an
entity subject with a due date, occurrence key, signal properties, optional `delayDays`, provider
freshness and `requiresProKey`. The frequent `signal-schedules` worker runs each subscribed user's
effective schedules on their reporting-timezone day with two catch-up days, skips Pro-gated schedules
without a validated server key, and records each `(user, plugin, schedule, occurrence)` in
`signal_schedule_delivery` with the signal plan. See `kernel/backend/src/modules/signal-schedules/README.md`.

Media declares eight schedules: the four Order 13 release schedules (unchanged behavior), stale
**in progress** after 7 days and **on hold** after 14 days without lifecycle activity, and **episodes
available** for show and podcast series. Stale nudges read the stored library summary's lifecycle
state and latest activity, key the occurrence by that activity (one nudge per stale period; new
activity starts another), require Pro, and are on by default like other subscriptions. Items that went
stale before the catch-up window are not nudged. "New episodes of X are available" goes to unmonitored
caught-up series when the stored next airing arrives; monitored series already get `media.released`.
It only sees episodes Ryot already knows, because unmonitored data is not refreshed. Anime has no
caught-up state and is not covered. Monitoring is never enabled implicitly.

Owners: contract `PluginSignalSchedule` and shared `ryotql/row-source` query helpers; kernel
`definitions/signal-schedules` materialization and row-source validation, `signal-schedules`
worker/repository and test-support scan; `@ryot-app/ryotql-recipes/signal-schedules`; Media
`manifest/signal-schedules.ts`, `media.progress-stale` and `media.episodes-available` signals and
formatter. Generated migration: `kernel/backend/src/drizzle/20261029122906_signal_schedules/`.

Validation on **2026-10-29**:

- Affected package checks passed before tests; contract, recipes, kernel and Media tests passed (46
  Turbo tasks), including manifest schedule rules, materialization/field-kind validation, delayed
  bounds, the schedule recipe, Media schedule declarations, formatter cases and projected properties.
- E2E: `api/plugins/media/scheduled-notifications.test.ts` passed (3): the Order 13 release case, no
  stale nudge without a Pro key, and with Pro exactly one 7-day in-progress and one 14-day on-hold
  nudge, with 4-, 8- and 30-day items silent and a repeat scan sending nothing. Media (4) and Fitness
  (1) `calendar-sources.test.ts` also passed. "Episodes available" has no e2e: a stored next airing only
  becomes due on a later day.
- Final repository `bun run check`: **38 successful tasks**, **30 projects / 7,964 files**. Then
  `bun turbo --filter='!@ryot-app/e2e' test`: **51 successful tasks**. Earlier full runs found the
  stale Media input-projection inventory expectation (fixed) and Fitness DOM `waitFor` timeouts under
  load that passed on rerun.

### Phase 3 Order 13 acceptance — Release-day notifications

Accepted behavior: monitored show episodes, podcast episodes, anime airings and flat media releases
send one **Media Released** notification per occurrence and recipient ("S2E5 of Show has been released
today"). Season-zero specials are not notified; Calendar still shows them. The day is the recipient's
reporting timezone, or UTC when unset. Releases from the previous two days are caught up; older ones
are skipped. Monitoring applies only to provider-backed media, so the root must have a successful
provider check within 72 hours; otherwise delivery waits for the monitoring sweep. Unmonitored
library items, disabled subscriptions and missing dates send nothing.

Order 14 moved the declarations from a Calendar source `delivery` block to Media signal schedules
that reuse the same queries; the behavior above is unchanged. A recorded occurrence is not sent again
when its date moves. Delivery uses the shared notification admission, recovery and outcome path.

Owners: Media signal schedules, `media.released` signal and formatter, and the kernel signal schedule
worker (see Order 14). The original migration is
`kernel/backend/src/drizzle/20261029110548_calendar_deliveries/`.

Validation on **2026-10-29**:

- Affected package checks passed before tests. Affected package tests passed (46 Turbo tasks), including
  new delivery bounds, recipe, definition-validation, Media source and formatter cases. A first run hit
  load timeouts in the unchanged backend compiler suite; it passed alone and in the rerun.
- E2E: the release case now in `api/plugins/media/scheduled-notifications.test.ts` passed. A stale monitored release is held, the
  monitoring sweep refresh releases it once, a repeat scan sends nothing and an unmonitored library
  release is silent. `api/plugins/media/calendar-sources.test.ts` (4) and
  `api/plugins/media/media-monitoring/media-entity-update-signals.test.ts` (2) also passed.
- Final repository `bun run check`: **38 successful tasks**, **30 projects / 7,935 files**. Then
  `bun turbo --filter='!@ryot-app/e2e' test`: **51 successful tasks**.

### Phase 2 Order 10 acceptance — Provider graph and accumulated data collection

Provider entities carry `check_after`, which defaults to seven days after insertion and is pushed
forward by provider refreshes and active watches. Plugin relationship schemas may declare
`retention: "composition"` (members live and die as one unit) or `"root"` (the relationship keeps
its endpoints). Media declares show/season/episode and podcast/episode as compositions and trending
as a root. The frequent `entity-graph-collection` cron takes due provider entities, expands them to
composition units and locks members with `SKIP LOCKED`. A unit is live when any member is user-owned,
not yet due, used by an event, linked by a user or root relationship, pending enrichment or import,
named by a typed entity reference in user-owned properties, or mentioned by pending background work,
pending automation triggers or saved views. Dead units one global reference away from a live unit
are deferred seven days. Everything else is deleted with its dependent rows, and surviving neighbors
have `related_populated_at` cleared so they repopulate. A pending or running backup pauses collection.

Accepted submissions must be within seven days of server time. Older or future-dated submissions fail
with `SubmissionExpired` (410). Mutation receipts are pruned after 14 days once no unexpired workflow
execution or pending batch candidate can replay them. Settled background work older than seven days
is pruned, except the latest row per scope and jobs that an event stream still references.

Validation on **2026-10-28**:

- New kernel suites cover graph collection, background-work pruning, receipt pruning and the submission
  window. The collector tests cover orphan and translation deletion, user, event and root deferral,
  whole-unit composition decisions, one-hop references with neighbor refresh, typed references, the
  backup fence, and skipping writer-locked rows. Fixed-timestamp tests now submit at the current time.
- Affected e2e files passed: `api/kernel/entity-user-data/entity-user-data.test.ts`, including the new
  expired-submission case, plus `api/plugins/fitness/workout-actions.test.ts`,
  `api/plugins/fitness/measurements.test.ts`, `api/plugins/media/activity-log.test.ts`,
  `api/kernel/collections/ordering.test.ts` and `api/plugins/media/custom-entity-editor.test.ts`.
  The first measurements run hit a 12-second database stall during server startup. Workflows stopped
  after cluster shard-lock storage timed out, before any new cron task had run, and the unchanged
  rerun passed.
- Final repository `bun run check`: **38 successful tasks**, **30 projects / 7,504 files**. Then
  `bun turbo --filter='!@ryot-app/e2e' test`: **51 successful tasks**.
- One additive migration adds relationship `retention`, `entity.check_after`, and indexes for due
  entities, receipt age, workflow execution lookup and stream-current jobs. No compatibility path,
  version change or type-checker bypass was added. This item is **Done**.

## Functional inventory

Paths abbreviated as `modules/...` in the tables below are under
`kernel/backend/src/modules/...`.

### Accounts, administration, and infrastructure

| V1 behavior                                                 | Status                          | Current V2 home and limits                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Register, login/logout, OIDC, long-lived auth tokens        | Reshaped                        | `modules/accounts/auth/service.ts`: Better Auth hosted login, external OIDC, OAuth 2.1/PKCE for web/native, API keys. Application APIs accept OAuth bearer tokens or `X-Api-Key`, not hosted-login cookies. Settings → Access manages connected apps and API keys with read-only, confirm-before-write or unattended write access. Username login becomes email login.                                                                                    |
| TOTP setup, verification, disable, recovery codes           | Covered                         | Better Auth two-factor plugin, hosted `/oauth/two-factor`, kernel Account settings. Availability depends on a credential account.                                                                                                                                                                                                                                                                                                                         |
| Password-change sessions and admin provisioning/reset       | Reshaped                        | Instance Admin provisions credential/OIDC accounts and obtains Better Auth reset links; links expire after 30 minutes. No V1 password-change-session wire contract.                                                                                                                                                                                                                                                                                       |
| User details, preferences, account name                     | Covered; reshaped               | Self `user` reads use RyotQL; kernel preferences include `language`, `disableIntegrations`, `reportingTimeZone` and `ratingScale`; domain preferences belong to installations. The Account screen offers self-service display-name editing through the protected `/account/name` command. See [account and preference differences](#account-and-preference-differences).                                                                                  |
| User listing, disable/delete/reset                          | Covered                         | `modules/instance-admin` commands plus admin RyotQL `user` and `userLifecycleOperation` reads; client `kernel/client/src/routes/instance-admin`. Reset/delete are durable operations. Normal user reads see only self; the old claim that any authenticated caller receives the full user list is wrong.                                                                                                                                                  |
| Admin impersonation                                         | Reshaped                        | Instance Admin one-use 60-second handoff, PKCE, one-hour impersonation session, client banner and explicit exit. This replaces the admin use of access links; public read-only sharing is covered separately by publications.                                                                                                                                                                                                                             |
| Access links / public sharing                               | Reshaped                        | `modules/publications`: owners publish kernel collection/saved-view selections or owned published user pages in live or snapshot mode with labelled, expiring, revocable links. Visitors need no account; only server-declared queries run, with owner-bound arguments and explicitly allowed visitor parameters. Whole-account access links, usage-count limits and collaborators are not reproduced. See [current publications](#current-publications). |
| Demo account                                                | Reshaped                        | `USERS_DEMO_ACCOUNT_ID`, `/demo`, credential-scoped restrictions. Owner credentials remain unrestricted; shared demo changes persist, with no periodic reset.                                                                                                                                                                                                                                                                                             |
| Admin application-log download                              | Covered                         | `modules/instance-admin/logs.ts`, contract `modules/instance-admin/logs.ts`: paged active/rotated files, individual downloads and ZIP-all. Signed tickets expire after five minutes and are reusable until expiry, unlike V1's consumed single-use token.                                                                                                                                                                                                 |
| Core details and capabilities                               | Reshaped                        | `/system/config` reports version, frontend origin, auth, SMTP availability, Pro state, analytics, and storage provider. Provider/schema/source catalogs supply domain capabilities through RyotQL. Not just an auth-config payload.                                                                                                                                                                                                                       |
| Health and observability                                    | Reshaped                        | `/system/health` checks PostgreSQL; structured rotating logs and optional OTLP replace the Rust process facilities. There is no S3 bucket probe in this health response.                                                                                                                                                                                                                                                                                  |
| Server Pro key and feature entitlements                     | Done                            | `kernel/backend/src/platform/entitlements.ts`: Unkey verification, expiry validation, one-hour cache, and the shared entitlement model used by every agreed gate (Orders 22–23).                                                                                                                                                                                                                                                                          |
| File upload/download/delete                                 | Reshaped                        | `modules/assets`: upload intents/completion, owned managed assets, download resolution, safe unreferenced cleanup, local permanent-storage fallback and S3. Temporary imports use local working storage. See [asset lifecycle](#asset-lifecycle).                                                                                                                                                                                                         |
| User data export and listing                                | Reshaped                        | `modules/backups`: durable export, RyotQL `backupRun` listing, short-lived download URL and deletion; kernel Backup settings. It replaces V1's S3 JSON export/list-by-prefix mechanism.                                                                                                                                                                                                                                                                   |
| Restore                                                     | Covered; additional V2 behavior | Atomic clean-account restore of validated backup archives, dependencies, private compiled plugins and assets. Secrets are redacted where required. Backup is not a credentials/session dump and is not the V1 Generic JSON format.                                                                                                                                                                                                                        |
| Manual cache expiration / arbitrary background-job dispatch | Reshaped                        | Owning workflows, mutation invalidation, entity watches, automatic reconciliation, automation retry UI, and scheduler replace the global V1 controls. Explicit entity enrichment refreshes successful provider data. No general user `expireCacheKey` or `deployBackgroundJob` equivalent.                                                                                                                                                                |

Primary evidence: `packages/contract/src/modules/{account,instance-admin,system,assets,backups}`;
`kernel/backend/src/modules/{accounts/auth,backups}/README.md`;
`kernel/backend/src/platform/{config/definition,pro-key,storage/download-tickets}.ts`.

### Current publications

Publications bind either the kernel publication page over a collection/entity-browser saved view
or an owned published user page. Live mode follows current source data and the latest published
page. Snapshot mode freezes each declared query's first result page, its execution clock, page
definition, presentation and dependency artifacts; refresh requires republishing. Snapshot visits
do not run live queries or accept changed arguments, filters, sorts or pagination.

Visitors submit a declared query name and values, never query documents. The server runs live
queries under the owner's plugin-audience authority in a read-only transaction; there is no
separate publication execution scope. Owner arguments bind parameters, and only parameters listed
in `visitorParameters` may change. Kernel pages constrain items and both relationship endpoints to
their bound selection and omit private progress, ratings and measurements from public cards.
User pages may deliberately query owner data through their declared queries; they do not inherit
the kernel page's item-only contract. Visitor frames have no write access.

The current limits are 2 MiB per live response or complete snapshot capture, six concurrent reads
per visitor session and a ten-second query statement timeout. Source selections use the shared
RyotQL materialization bounds, rather than the historical 5,000-item publication limit. Link
exchanges permit ten attempts per visitor address per minute. Every request rechecks revocation,
expiry, owner disablement and the instance publication switch; owner previews use linkless sessions.

Backups retain publication definitions, snapshots and their captured composition artifacts, remap
page/source and asset references, and restore snapshots without compilation. Links and visitor
sessions are never portable, so restored publications require new links. Snapshot assets remain
referenced for managed-asset retention.

Evidence: `packages/contract/src/modules/publications/{schemas,bindings}.ts`,
`kernel/backend/src/modules/publications/{README.md,runtime.ts,visits.ts,model.ts}`,
`kernel/backend/src/modules/ryotql/README.md`, `kernel/backend/src/modules/backups/README.md`.

### Current history and record processing

The kernel `modules/derived-values` owner runs schema-declared folds. Media's `fold.media-history`
derives automatic completions, consumption contributions and library-link summaries from subject
history and provider inventory. Fitness's `fold.exercise-records` computes set statistics and
personal bests per exercise and recorded exercise kind. Both preserve source history; they replace
the earlier correction continuations, library-summary processor and workout-record-step script.

Interactive event writes commit first, then fold their subjects in the same request through the
fold-job path, and the request waits for the fold to write; a fold that fails leaves the write
committed and the subject pending until its job finishes it. Background imports/integrations queue
subject folds. Provider/status
and inventory changes request refolds, while plugin changes, migration and restore queue rebuilds.
Current-revision projections remain visible while background processing is pending or failed, with
processing status exposed separately. A successful backup restore does not imply finished rebuilds.

Media's subject fold state retains suppressed occurrences and frozen completion inventories.
Backups retain that state and restore/merge remap and absorb it before refolding; event and
relationship projections are rebuilt. Correcting supporting history can repair automatic records,
while explicit records and deleted-occurrence suppressions retain their established semantics.

Evidence: `kernel/backend/src/modules/events/README.md` (Folds),
`kernel/backend/src/modules/derived-values`, `kernel/backend/src/modules/backups/README.md`,
`plugins/media/backend/{media-fold.sandbox.ts,fold/history.ts,fold/consumption.ts}`,
`plugins/fitness/backend/exercise-records.sandbox.ts` and both plugins' schema declarations.

### Media, library, and discovery

| V1 behavior                                           | Status             | Current V2 home and limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Eleven media lots                                     | Covered            | Media schemas for book, comic-book, anime, movie, show, manga, audiobook, podcast, video-game, music and visual-novel; type-owned detail screens and presentations.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Provider search, details, person/company/group lookup | Reshaped           | Provider operations, `/entity-providers/search`, queued `/entity-providers/imports`, entity watches, and RyotQL. Search and library import are distinct. Providers are plugin-owned, not kernel scripts.                                                                                                                                                                                                                                                                                                                                                                                |
| Browser-extension metadata lookup                     | Covered            | Media `metadata-lookup`, integration-authenticated and restricted to the browser-extension integration; TMDB movies before shows. Extension uses `apps/browser-extension/src/lib/contract-client.ts`.                                                                                                                                                                                                                                                                                                                                                                                   |
| User media/people/group lists                         | Partial            | Built-in saved views and the generic entity browser with search plus schema-declared filters and sorts: status, times completed, rating, completion/activity/release/added dates, source, owned and monitored for titles; source, rating and dates for creators. The default sort is activity for titles, credit count for creators, parts for groups. No random sort or V1 filter presets.                                                                                                                                                                                             |
| Media-library admission                               | Reshaped           | Required Media entity/import/event/collection hooks add `in-media-library`; new memberships record `add-to-media-library`. Library membership is persistent intent, not a materialized set of V1 reasons. No reason recomputation/removal sweep.                                                                                                                                                                                                                                                                                                                                        |
| Seen/progress/status history                          | Reshaped           | `backlog`, `progress`, `complete`, `dropped`, `on_hold`, plus Anime/Manga independent `item-complete` events and integration `list-state` snapshots; plugin `media-activity-log`, history UI, and RyotQL lifecycle recipes. Events can be edited and deleted.                                                                                                                                                                                                                                                                                                                           |
| Completion, rewatch, episodic progress                | Reshaped           | `fold.media-history` owns automatic completion, per-cycle coverage, consumption contributions and library summaries; the episodic-session policy assigns sessions. Season/episode queries and next-up expose that state. Shows/podcasts distinguish `caught_up` from terminal `complete`; specials do not block completion. Anime/Manga progress uses cumulative position without expanding every intermediate item; separately recorded `item-complete` occurrences preserve independent episode/chapter/volume history without advancing cumulative progress or completing the title. |
| Correct/delete existing history or reviews            | Covered            | Kernel `PATCH`/`DELETE /events/:eventId`; Media activity/review update/delete operations and row menus. Snapshot preconditions detect stale edits. Media-owned completion evidence and atomic reconciliation repair derived records, preserve explicit overrides and deletion suppressions, and keep corrections silent.                                                                                                                                                                                                                                                                |
| Ratings and review text/spoilers                      | Covered; reshaped  | Private `review` events support rating-only, text-only or combined content, spoilers and create/update/delete. Storage stays 0–100; the kernel `ratingScale` preference selects 100, 10, five half-stars or three-point smiley display across Media, Fitness and collection reviews. Order 19 adds positions and optional consumption-event links; public review visibility stays excluded.                                                                                                                                                                                             |
| Collections and membership metadata                   | Partial            | Kernel collections CRUD, strict member-field schemas, add/remove/upsert membership, paged browser/detail renderer, search/type/property/cross-collection filters, server-owned reordering with revision-fenced pagination and shared haptics, plus member-type filters and sorts declared by plugin schemas and a date-added filter. Shared browser selection supports bulk add/remove; collection detail opens private review management. Learned membership choices remain absent. Details below.                                                                                     |
| Owned and Monitoring default collections              | Reshaped           | Owned/ownedOn annotations on `in-media-library`; `media-monitoring` relationships and explicit status/enable/disable operations. Both have client controls. They are not protected kernel collections.                                                                                                                                                                                                                                                                                                                                                                                  |
| Watchlist, In-Progress, Completed smart collections   | Reshaped / partial | Lifecycle-derived home lists replace the state-list role. V2 does not maintain ordinary named collections or automatically enable monitoring when logging progress. New aired episodes affect live coverage without a collection-moving job; unmonitored caught-up series get a “more episodes available” notification.                                                                                                                                                                                                                                                                 |
| Custom metadata/person/group                          | Covered            | Manifest editors, shared SDK editor, `POST /entities/editor`, and owner-only create/edit routes cover media, people, companies, groups, show seasons/episodes and podcast episodes. Atomic saves compare loaded entity/relationship baselines and preserve unrelated fields/assets. API custom-media saves derive missing publish years from full valid dates; explicit years remain unchanged. Children are deleted only without history. Duplicate actions are deferred.                                                                                                              |
| Genres                                                | Covered; reshaped  | `genre` entities, local `genre.media-catalog` identities and typed `<schema>-to-genre` links; provider population, migration, any/all/none filters, pickers and private custom genres. No standalone V1 genre-list/detail page is shipped.                                                                                                                                                                                                                                                                                                                                              |
| Creator and group associations                        | Covered            | Typed ordered relationships, creator credit rails and paged credit modals, group member screens; character names retained on person credits. Custom media and credit-bearing groups edit incoming credits; groups edit their members.                                                                                                                                                                                                                                                                                                                                                   |
| Recommendations                                       | Reshaped           | `media-suggestion` graph, detail rails, `latestCompletionSuggestionsRecipe`, Media home and Order 15 collection recommendations. V1 randomized multi-source selection, fallback, enabled-lot filtering and candidate sampling are not reproduced.                                                                                                                                                                                                                                                                                                                                       |
| Trending                                              | Covered; reshaped  | Media infrequent cron populates `media-trending`, TMDB movie/show scripts and `trendingLatestMediaRecipe`; consumed by Media home. Not a missing dedicated endpoint or saved view.                                                                                                                                                                                                                                                                                                                                                                                                      |
| Watch providers                                       | Covered            | TMDB movie/show properties and detail UI filtered by viewer region, offer kinds and JustWatch attribution. Data includes stream/free/ads/rent/buy. V1's user-defined consumption-source lists are now Media per-type settings, not dropped.                                                                                                                                                                                                                                                                                                                                             |
| Media trailers/videos                                 | Excluded           | V1's embedded video tab and provider trailers have no V2 Media equivalent and will not be ported, by the owner's 2026-11-14 decision. Fitness videos are unaffected.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Original-language metadata                            | Covered            | Optional movie/show properties, all four TMDB/TVDB detail paths, summary recipes/detail facts and retained V1 migration values use shared canonical language codes. Order 21 covers only these source/type combinations with actual source data; absent values remain absent. This is separate from user language and translation preferences.                                                                                                                                                                                                                                          |
| Translated titles/descriptions/images                 | Reshaped           | `modules/entities/localization`, durable enrichment requests and generation-bound overlays; user-language RyotQL resolution, watches and retry controls. TMDB/TVDB show children and iTunes podcast episodes have translation bindings; the old blanket episode-translation gap is wrong. Per-provider language preferences are not preserved as such.                                                                                                                                                                                                                                  |
| Provider-change monitoring                            | Covered; reshaped  | Media monitoring sweep refreshes eligible global provider entities; entity/relationship detectors emit persisted signals, catalog subscriptions and notification formatters. Includes monitored people/company associations. No global V1 periodic partial-state reset.                                                                                                                                                                                                                                                                                                                 |
| Calendar and upcoming                                 | Partial / reshaped | Kernel Calendar with month/agenda and source visibility; Media show/podcast episodes, anime airings and flat releases; Fitness workouts. Dates come directly from entities/JSON via recipes, so nightly `calendar_event` materialization is unnecessary. The home **Upcoming** rail covers monitored and actively followed show/podcast episodes, anime airings and monitored releases with days-ahead and one-per-title settings (row 11). Its query window uses the server clock and account reporting timezone; tile captions group instants by device-local day.                    |
| Analytics                                             | Covered; reshaped  | Unified Analytics destination with Media and Fitness sections: period comparison and grouping, trends, hourly activity, consistency, rankings and record drill-downs, plus per-entity consumption summaries. Values stay visible while processing, with a note. The follow-up redesign passes targeted API/browser and real-dump acceptance; see Order 16. **Save image** exports the active report through the shared report and file-saving infrastructure; see Order 20.                                                                                                             |
| Merge/disassociate user data                          | Covered; reshaped  | Media detail **Your data** controls confirm removal or same-schema merge through `media-user-data` and the canonical `/entity-user-data/merge` and `/entity-user-data/clear/:entityId` owner. Scope includes child history, reviews, annotations, monitoring, collections and correction evidence; metadata and structural links remain. Merge preserves explicit records and destination conflict values; missing or ambiguous child mappings reject atomically. Imports and integrations may restore removed data normally.                                                           |
| Recently-consumed flag                                | Partial / reshaped | V1 `userEntityRecentlyConsumed` reads a time-limited debounce cache marker, not a recently-consumed list. Integration admission now has persistent debounce/duplicate checks, but there is no corresponding public flag or V1 dashboard badge.                                                                                                                                                                                                                                                                                                                                          |

Primary evidence: `plugins/media/{README.md,manifest/plugin.ts,manifest/saved-views.ts}`;
`plugins/media/shared/{lifecycle-expressions,episodic-recipes,lifecycle-list-recipes,discovery-recipes,activity-recipes,upcoming-recipes,media-entity-editors}.ts`;
`kernel/backend/src/modules/entities/{user-data/service,providers/enrichment}.ts`;
`packages/ryotql-recipes/src/{collections,calendar}.ts`;
`packages/kernel-renderers/{README.md,src/collection-detail.tsx,src/calendar.tsx}`.

### Fitness

| V1 behavior                                               | Status                 | Current V2 home and limits                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exercise dataset, details, search/filter, custom exercise | Covered; reshaped      | Free Exercise DB provider and Fitness Catalog target/equipment providers, library picker, detail/history UI and shared entity editor. Dataset population is on demand, not a startup import of every exercise.                                                                                                                                                                                                          |
| Exercise taxonomy, instructions, assets                   | Covered                | Typed targets/equipment relationships, target roles, instructions and managed attachments. Standard and private taxonomy pickers support import and creation.                                                                                                                                                                                                                                                           |
| Exercise settings                                         | Partial / reshaped     | Installation unit/rest/sound/timer settings and per-exercise membership overrides. Stored units are kg/km/seconds; changing display units does not rebuild history. V1 `exclude_from_analytics` has no equivalent.                                                                                                                                                                                                      |
| Exercise merge                                            | Covered; reshaped      | `exercise-merge` moves user data and collection links, replaces template references and triggers record repairs. Accepts custom and provider-backed sources of the same kind, moving only the caller's data and preserving shared metadata and other users' data. Multi-step merge is retry-to-complete, not atomic.                                                                                                    |
| Workouts: create/edit/delete, attributes, repeat          | Covered; reshaped      | `workout-editor-save`, `workout-delete`, `workout-time-correction`, shared live/historical editor and repeat flows. Atomic source save, stale baselines, durable retry identities, notes/media, confirmed sets, rest timers, supersets and device drafts.                                                                                                                                                               |
| Media consumed during a workout                           | Excluded               | V1 workout details queried media consumption during the workout interval and displayed linked titles. No equivalent V2 recipe/client panel was found; excluded from porting by the owner on 2026-11-10.                                                                                                                                                                                                                 |
| Workout duration and unit handling                        | Reshaped               | Active duration excludes explicit pauses and remains distinct from elapsed timestamps. Time correction preserves recorded duration unless explicitly changed; unlike V1, editing times does not silently replace it with elapsed duration.                                                                                                                                                                              |
| Templates: list/detail/create/edit/delete/use             | Covered                | Template saved view/detail, shared editor and explicit delete; templates store plans without workout execution events. Writes/replacement and protected notes/media have current Pro rules.                                                                                                                                                                                                                             |
| Personal bests, derived set stats, history repair         | Covered; reshaped      | `fold.exercise-records` in `backend/exercise-records.sandbox.ts` reads ordered sets per exercise and recorded kind and writes statistics/personal-best projections. Interactive event writes fold after their commit and wait for it; background work and rebuilds use kernel fold jobs, with pending/failed status exposed. Source sets and workouts are preserved and historical notification hooks are not replayed. |
| Exercise reviews/notes                                    | Covered; reshaped      | Private exercise `review` events, note create/update/delete and detail UI. No public reviews, comments or likes.                                                                                                                                                                                                                                                                                                        |
| Measurement logging/list/edit/delete/charts               | Covered; reshaped      | Metric entities, entry entities and session-linked reading events; dynamic metrics, pinning, composer, trends and paged history. Names on V1 measurement entries are not retained; time and comments are. Multi-call reading edits may partially commit.                                                                                                                                                                |
| Fitness analytics                                         | Covered; reshaped      | Analytics section with period totals and comparisons, trends, workout-start hours, consistency, taxonomy rankings, workout drill-downs and measurement trends, alongside workout summaries and history. The follow-up redesign passes Order 16 acceptance. **Save image** exports the active report, including displayed measurement tables and charts; see Order 20.                                                   |
| Strong, Hevy, OpenScale imports                           | Covered                | Fitness-owned sources and bounded import workflows; chronological processing and unit normalization. Strong provides active duration, Hevy leaves it unknown; OpenScale reuses normalized metrics.                                                                                                                                                                                                                      |
| Native workout experience                                 | Additional V2 behavior | Shared Capacitor client, native rest alerts/haptics/screen-awake control, device-local recovery, iOS Live Activities. This is not server reminder delivery.                                                                                                                                                                                                                                                             |

Primary evidence: `plugins/fitness/{README.md,manifest/plugin.ts,manifest/schemas}`;
`plugins/fitness/backend/{operations,automations,exercise-records.sandbox.ts}`;
`plugins/fitness/shared/{workout-records,workout-list-recipes,measurement-recipes}.ts`;
`kernel/backend/src/modules/events/README.md`; `kernel/client/README.md`.

### V2-only platform facilities

These facilities explain where V1 behavior now lives; they are not additional V1 port gaps.

| Facility                                                                                                                                            | Current owner                                                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| System/private plugin archives, immutable revisions, install/uninstall, readiness, quarantine, encrypted configuration and installation preferences | `modules/plugins`, `modules/definitions`; Settings → Plugins inspects, installs and updates private archives through one wizard                                                                                                     |
| Backend/client authoring builds, deterministic archives and plugin-facing APIs                                                                      | `packages/plugin-backend-compiler`, `packages/plugin-client-compiler`, `packages/plugin-archive`, `packages/cli`, plugin SDKs and `packages/plugin-kit`                                                                             |
| Isolated backend script execution, bounded host capabilities, egress/rate limits and durable replay                                                 | `kernel/sandbox`, `modules/scripts`, `kernel/backend/src/platform/egress`; the sandbox still includes a native Rust daemon                                                                                                          |
| Persisted lifecycle policies, hooks, signals, subscriptions, run history and retry                                                                  | `modules/automations`, plugin hook declarations and kernel Automation History settings                                                                                                                                              |
| User-scoped generic reads, typed declared queries, custom/built-in saved views, renderer composition and workspace homes                            | `modules/ryotql`, `modules/saved-views`, plugin `manifest/queries.ts`, shared recipes and kernel renderers; execution resolves declared plugin, saved-view and page sources with typed arguments and server-bound reporting windows |
| User-authored Pages: source drafts, compile diagnostics, read-only previews, publishing, saved views, write grants and backup/restore               | `modules/pages/{authoring,preparation}`, `packages/plugin-client-compiler`; Settings → Pages; assistant edits revoke page write grants                                                                                              |
| Ryo conversations, durable turns, queued messages, write approvals, questions, page authoring and portable history                                  | `modules/assistant`, kernel Ryo panel and settings; provider credentials are encrypted and redacted from backups                                                                                                                    |
| Shared agent tools and per-user capabilities discovered with `search` and called through sandboxed `execute`                                        | `modules/agent-tools`, `modules/scripts`, plugin operation/query declarations; Ryo and MCP share dispatch and per-write authorization                                                                                               |
| MCP connections and credential access levels                                                                                                        | `modules/mcp`, `modules/accounts/auth`, `modules/oauth-connections`; `/api/mcp` accepts resource-scoped OAuth or API keys; Settings → Access manages and revokes credentials with read-only, confirm or unattended write access     |
| Atomic user commands, replay receipts, source-preserving folds/projections and live enrichment hints                                                | `modules/user-commands`, `modules/mutations`, `modules/events`, `modules/derived-values`, `modules/entities`                                                                                                                        |
| Sandboxed client pages and semantic native capabilities                                                                                             | `kernel/client`, `packages/plugin-client-contract`, client/UI SDKs; plugin frames receive no bearer credentials or native authority                                                                                                 |

Evidence: `kernel/backend/src/modules/{ryotql,saved-views,assistant,agent-tools,mcp,plugins}/README.md`,
`kernel/backend/src/modules/pages/authoring/README.md`,
`kernel/backend/src/modules/accounts/auth/README.md`;
`apps/docs/src/concepts/{pages,ryo}.md`, `apps/docs/src/guides/{mcp,private-plugins}.md`.

## External-source inventory

### Metadata providers

All **18 V1 vendor families** still have V2 Media implementations. This is vendor and
schema coverage, not a promise of identical fields, ranking, pagination or live availability.
V2 splits a vendor into root-schema providers and operation scripts.

| Vendor        | V2 root schemas declared in `plugins/media/manifest/plugin.ts` |
| ------------- | -------------------------------------------------------------- |
| AniList       | anime, manga, person, company                                  |
| Audible       | audiobook, audiobook-group, person                             |
| Giant Bomb    | video-game, video-game-group, person, company                  |
| Google Books  | book                                                           |
| Hardcover     | book, book-group, person, company                              |
| IGDB          | video-game, video-game-group, company                          |
| iTunes        | podcast                                                        |
| Listen Notes  | podcast                                                        |
| MangaUpdates  | manga, person                                                  |
| Metron        | comic-book, comic-book-group, person                           |
| MusicBrainz   | music, music-group, person                                     |
| MyAnimeList   | anime, manga                                                   |
| Open Library  | book, person                                                   |
| Spotify       | music, music-group, person                                     |
| TMDB          | movie, show, movie-group, person, company                      |
| TVDB          | movie, show, movie-group, person, company                      |
| VNDB          | visual-novel, person                                           |
| YouTube Music | music, music-group, person                                     |

Additional local providers are Media Catalog genres and Fitness Catalog targets/equipment;
Free Exercise DB replaces V1's GitHub exercise-library job. Child show seasons/episodes and
podcast episodes are populated through parents. Search, details, resolve, translate, related
and trending are separate bindings: not every provider implements every operation.

Evidence: V1 `crates/providers/*`; V2 `plugins/media/backend/providers/*` and
`plugins/fitness/{manifest/plugin.ts,backend/providers}`. Required credentials now belong to
plugin config (`plugins/media/manifest/config.ts`), with readiness checks before execution.

### Import sources

V1's `ImportSource` enum has **20** entries, not approximately 19. V2 declares **17 Media
sources**, **3 Fitness sources**, plus kernel **Data JSON**. Spotify history is new; V1
Generic JSON is replaced, not accepted as an unchanged input format.

| V1 source        | V2 source / input                                    | Inventory result                                   |
| ---------------- | ---------------------------------------------------- | -------------------------------------------------- |
| IGDB             | Media `igdb`, CSV + collection                       | Present                                            |
| IMDb             | Media `imdb`, watchlist/ratings CSV                  | Present; dates/ratings/backlog rules implemented   |
| Plex             | Media `plex`, server API                             | Present                                            |
| Hevy             | Fitness `hevy`, CSV + timezone                       | Present                                            |
| Trakt            | Media `trakt`, user/list API or export ZIP           | Present; export mode needs no Trakt API credential |
| Movary           | Media `movary`, history/ratings/watchlist CSVs       | Present                                            |
| AniList          | Media `anilist`, JSON + timezone                     | Present; cumulative anime/manga progress           |
| Grouvee          | Media `grouvee`, CSV                                 | Present                                            |
| Netflix          | Media `netflix`, export ZIP + optional profile       | Present                                            |
| Watcharr         | Media `watcharr`, JSON                               | Present                                            |
| Jellyfin         | Media `jellyfin`, server credentials                 | Present                                            |
| OpenScale        | Fitness `open_scale`, CSV + timezone                 | Present                                            |
| Strong App       | Fitness `strong_app`, CSV + timezone                 | Present                                            |
| Goodreads        | Media `goodreads`, CSV                               | Present                                            |
| Hardcover        | Media `hardcover`, CSV                               | Present                                            |
| StoryGraph       | Media `storygraph`, CSV                              | Present                                            |
| MyAnimeList      | Media `myanimelist`, anime/manga XML or gzip         | Present                                            |
| Generic JSON     | Kernel `data-json`, owner-qualified generic document | Replacement; no direct V1 `CompleteExport` parser  |
| MediaTracker     | Media `media_tracker`, server API                    | Present; unsupported identifiers produce issues    |
| Audiobookshelf   | Media `audiobookshelf`, server API                   | Present; finished history and collections          |
| No V1 enum entry | Media `spotify`, extended-history ZIP                | Added                                              |

The pipeline now includes captured inputs, pinned code/config/settings, stable per-record
operation IDs, sorted spill/merge artifacts, provider resolution/population, incremental
commits, failure downloads, cancellation and restart recovery. Separate import runs can
still duplicate earlier history. Data JSON resolves document dependencies; Fitness creates
exercise references before workout sets. The old blanket dependency-order gap is wrong.

Two old edge-case differences remain: Media can retain an association-only source item,
instead of V1's global discard of items with no history/reviews/collections; same-time media
records sort by entity identity, timestamp and source item/event indexes, not V1's secondary
season/episode/chapter/volume ordering. These are identified differences, not proof of a
broken importer. V1 exports require conversion or the startup V1 database migration, not
the V2 backup restore endpoint.

Evidence: `crates/models/enum/src/user_enums.rs`, `crates/utils/dependent/import/src/lib.rs`;
`plugins/{media,fitness}/manifest/plugin.ts`; `plugins/media/backend/imports/{collection,helpers}.ts`;
`kernel/backend/src/modules/imports/{README.md,data-graph.ts}`.

### Integrations

| V1 provider / mode     | V2 implementation                                        | Status and material difference                                                                        |
| ---------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Emby sink              | Media `emby`                                             | Present; episode-to-series resolution                                                                 |
| Kodi sink              | Media `kodi`; existing Python add-on posts playback JSON | Present                                                                                               |
| Plex sink and yank     | Media `plex_sink`, `plex_yank`                           | Present; yank supports ownership                                                                      |
| Jellyfin sink and push | Media `jellyfin_sink`, `jellyfin_push`                   | Present; completion push hook and sink provider-ID resolution                                         |
| Komga yank             | Media `komga`                                            | Present; API-key auth, positional manga progress and ownership                                        |
| Audiobookshelf yank    | Media `audiobookshelf`                                   | Present; in-progress snapshot and optional paged ownership; manual import owns finished history       |
| YouTube Music yank     | Media `youtube_music`                                    | Present; local-day confirmation claims and completion behavior                                        |
| Browser-extension sink | Media `ryot_browser_extension`                           | Present; Pro-gated, disabled-site setting and metadata lookup                                         |
| Radarr / Sonarr push   | Media `radarr`, `sonarr`                                 | Present; configured collection-add hooks                                                              |
| Generic JSON sink      | Kernel `data-json` webhook                               | Replaced; legacy provider removed and explicitly skipped by migration, not an unimplemented sink stub |
| No V1 provider entry   | Media Spotify and AniList OAuth yanks                    | Added; AniList uses list-state snapshots, not invented historical watches                             |

Kernel integration CRUD, enabled state, manual user sync, scheduled yank sync, durable sink
ingress, owned run history/issues and the disablement notification are present. Automatic disable
is opt-in through `disableOnContinuousErrors`, whose default is **false**. When enabled, a qualifying
source failure disables the integration only if its five latest eligible settled health outcomes
are all failed; held work and selected non-source failures are excluded from the health window.
Ownership is stored on library relationships,
not an Owned collection. Provider minimum/maximum normalization, percent debounce,
positional duplicate suppression and timestamp fallback now live in Media import application
(`backend/imports/integration-progress.ts`), not the old event-policy file. Push hooks and
notification formatters use one external-delivery attempt without automatic uncertain retry.

Self-hosted integrations whose destinations use private or loopback addresses require the
appropriate CIDRs in `SERVER_EGRESS_ALLOWED_NETWORKS`. The same egress policy applies to relevant
provider/import, notification and OAuth requests. This is an operational prerequisite, not a missing
integration implementation; hard-blocked address ranges cannot be enabled by the allowlist.

Evidence: V1 `crates/models/enum/src/integration_enums.rs`, `crates/services/integration`;
V2 `plugins/media/{manifest/plugin.ts,backend/integrations,backend/automations}`;
`kernel/backend/src/modules/{integrations,imports}/README.md`,
`kernel/backend/src/modules/integrations/{service,worker,repository}.ts`,
`kernel/backend/src/platform/egress/address-policy.ts`.

## Scheduled and dependent behavior inventory

V1 dispatch is in `crates/backend/src/job.rs`; its background implementation root is
`crates/services/miscellaneous/background/src`. V2 frequent tasks are assembled in
`kernel/backend/src/boot/frequent-cron-job.ts`, while domain crons are plugin-owned.

| V1 task / job                                                         | V2 equivalent or gap                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frequent yank and `SyncUserIntegrationsData` / `SyncIntegrationsData` | Scheduled/manual integration sync workflows and captured-source application; covered.                                                                                                                                                                                   |
| `ProcessIntegrationWebhook`                                           | Durable integration ingress/run workflows; covered.                                                                                                                                                                                                                     |
| `ImportFromExternalSource`, import-report invalidation                | Durable roots, reconciliation, terminal failures, cleanup and cancellation replace restart/estimated-finish invalidation. V2 resumes interrupted work; it does not mark every pre-restart run failed or enforce V1's estimate deadline.                                 |
| `PerformExport`                                                       | Account backup export workflow, storage and download; covered with a different archive.                                                                                                                                                                                 |
| `AddEntitiesToCollection`, `RemoveEntitiesFromCollection`             | Membership commands/workflows plus import/host batches; covered without preserving the V1 job API.                                                                                                                                                                      |
| `HandleEntityAddedToCollectionEvent`                                  | Membership events and typed fields exist. V1's automatic learning of string/string-array `possible_values` is absent; choices are explicitly configured.                                                                                                                |
| `BulkMetadataProgressUpdate`, `HandleOnSeenComplete`                  | Media activity batches and source writers with `fold.media-history` completion/consumption reconciliation; reshaped. No V1 default-collection side effects.                                                                                                             |
| `HandleMetadataEligibleForSmartCollectionMoving`                      | Live episodic coverage replaces the state correction. No Completed→Watchlist collection move; `media.episodes-available` replaces its notification for unmonitored caught-up series (Order 14).                                                                         |
| Refresh monitored metadata and people                                 | Media monitoring sweep, provider refresh and semantic detectors; covered.                                                                                                                                                                                               |
| Reminder notification + removal                                       | Covered/reshaped: independent entity reminders use the frequent scheduler, durable delivery outcomes and explicit cancellation/history removal. Ordinary collection membership is unchanged.                                                                            |
| `recalculate_calendar_events`                                         | Replaced by query-time Calendar sources over populated entities and airing arrays; no missing materializer.                                                                                                                                                             |
| Notify users for released media                                       | Covered/reshaped: the frequent `signal-schedules` worker runs Media release schedules; no calendar table (Orders 13–14).                                                                                                                                                |
| Outdated seen-entry notifications                                     | Covered/reshaped: Pro-gated 7-day in-progress / 14-day on-hold signal schedules nudge once per stale period instead of daily (Order 14).                                                                                                                                |
| `regenerate_user_summaries`, `RecalculateUserActivitiesAndSummary`    | On-demand domain recipes and projections cover part of the result; no full V1 daily activity/summary reconstruction.                                                                                                                                                    |
| Integration sync to Owned collection                                  | Ownership sync annotates Media library links during integration application; covered/reshaped.                                                                                                                                                                          |
| `remove_useless_data`                                                 | Reshaped: the frequent `entity-graph-collection` cron deletes unused provider entities, children and genres by declared composition/reference retention, and receipt and background-work retention prune replay records. Legacy cache/access-link rows no longer exist. |
| `cleanup_user_and_metadata_association`                               | Accepted redesign: no reason recomputation or automatic deletion after the last history/review/collection reason disappears. Membership persists until explicit removal; full clear removes user data.                                                                  |
| `remove_cached_metadata_after_updates`, `expire_cache_keys`           | Direct RyotQL reads, mutation refresh hints, entity watches, TTL caches and trending refresh replace V1 recommendation-cache invalidation. No need to recreate obsolete application-cache rows.                                                                         |
| `put_entities_in_partial_state`                                       | No daily invalidation of every library provider entity. Watches fill missing base/related data; monitoring refreshes monitored data. Successfully populated unmonitored data refreshes only on explicit request.                                                        |
| `revoke_invalid_access_tokens`                                        | This function revokes expired/exhausted **access links**, not all login tokens. Publication links need no sweeper: every visitor request rechecks link expiry and revocation, and visitor sessions expire with their link. OAuth/API-key expiry is handled by auth.     |
| `rebalance_collection_ranks`                                          | Reshaped: canonical collection writes allocate sparse integer ranks and respace exhausted gaps transactionally, first in a bounded window and then set-based across a fully dense collection if needed. No separate job or V1 fractional-fragmentation thresholds.      |
| `UpdateExerciseLibrary`, `UpdateGithubExercises`                      | Free Exercise DB search/details and watched population replace eager whole-library loading. No exposed refresh-all-dataset command.                                                                                                                                     |
| Scheduled / explicit `ReviseUserWorkouts`                             | Replaced by `fold.exercise-records` and kernel fold/rebuild jobs, including rebuild admission for enabled migrated users. Source sets/workouts are preserved and historical notification hooks are not replayed.                                                        |
| `UpdateMediaDetails`, post-import person/group enrichment             | Provider import/population fetches base details; foreground interest completes related data, monitoring refreshes. Explicit enrichment refreshes successful data through the same population owner. No separate stub-enrichment job.                                    |
| `UpdateMediaTranslations`                                             | Generation-bound, language-scoped on-demand translation and explicit failed/cancelled-request retry; covered/reshaped.                                                                                                                                                  |
| `ReviewPosted`                                                        | Media `review.created` signal exists, but its actor audience replaces V1 notification to monitoring users of a public review. Not social-alert parity.                                                                                                                  |
| `PerformBackgroundTasks`                                              | Owning V2 schedulers/reconcilers replace one global maintenance job. Missing domain jobs are the specific rows above.                                                                                                                                                   |

V2 also reconciles bootstrap/account-lifecycle work, subject folds/rebuilds, automation runs and
retention, integration recovery, OAuth connections, upload intents, plugin catalogs and
installations, expired backup artifacts, completed workflow trees, mutation receipts and settled
background work. See `modules/garbage-collection/README.md` for workflow retention. Unused provider
entities follow the graph retention rules in `modules/entities/README.md`; library membership is a
root, not something the collector removes.

## Notification inventory

All nine V1 delivery platforms are implemented: **Apprise, Discord, Telegram, ntfy,
Gotify, Pushover, PushBullet, PushSafer and email**. Channels have create/update/delete/test
commands and settings UI; reads use the `notificationChannel` catalog. Subscriptions select
an exact kernel/plugin signal identity, not V1 platform-specific event filters.

| V1 notification                                                                       | Current result                                                                                                                                              |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Integration disabled after repeated errors                                            | Covered by kernel integration-disable signal and delivery.                                                                                                  |
| New workout                                                                           | Covered by Fitness `workout.created`; API-origin completions, not imported historical replay.                                                               |
| Metadata status / season count / episode discovery / anime episodes or manga chapters | Covered by Media status, season-count, episode-discovered and content-count signals.                                                                        |
| Person metadata / metadata-group association                                          | Covered; company associations have explicit signals too.                                                                                                    |
| Episode images / episode name / release-date changes                                  | Media detector signals exist; show-date and publish-year paths are explicit. Season-zero special episodes are excluded from these episode-change detectors. |
| Review posted                                                                         | Reshaped: author-only `review.created`, no public/cross-user model.                                                                                         |
| Reminder                                                                              | Covered by kernel `reminder.due`, shared subscriptions and durable per-channel delivery. Uncertain sends are not automatically repeated.                    |
| Metadata published today                                                              | Covered by Media `media.released` signal schedules: monitored shows, podcasts, anime airings and flat releases, excluding season-zero specials.             |
| Stale in-progress/on-hold                                                             | Covered by Pro-gated Media `media.progress-stale`, once per stale period.                                                                                   |
| Completed show moved back to Watchlist                                                | Reshaped: no collection move; unmonitored caught-up shows and podcasts get `media.episodes-available` when their next known episode airs.                   |

Evidence: `crates/models/enum/src/notification_enums.rs`;
`plugins/{media,fitness}/manifest/schemas/signal.ts`;
`plugins/media/backend/automations/{media-entity-updated,media-relationship-sync,media-association,review-created}.sandbox.ts`;
`kernel/backend/src/modules/notifications/delivery.ts`;
`kernel/backend/src/modules/automations/README.md`.

## Remaining gaps and decisions

These are behavioral differences found in current code, not a commitment to restore V1 behavior.
The [implementation order](#recommended-implementation-order) distinguishes
planned capabilities from decisions and accepted redesigns. The groups below are an inventory,
not a priority order or a requirement to reproduce an old table/job/endpoint. Do not reopen
resolved export, genre, Calendar, editor or projection work.

The owner approved only broader exercise merging in the 2026-11-10 follow-up and declined
porting the other proposed missing features. The historical differences below remain an inventory,
not an implementation backlog. Paid-feature policy was decided separately on 2026-11-15 as
Orders 22–23.

### Pro entitlements

Orders 22–23 implement the approved policy; see
[approved Pro entitlement ports](#approved-pro-entitlement-ports--2026-11-15).

V1 evidence: `server_key_validation_guard`/`is_server_key_validated` callers under `crates/` and
`isServerKeyValidated`/`ProRequiredAlert` uses in the V1 frontend (`apps/frontend/app` on `main`).
V2 evidence: `kernel/backend/src/platform/entitlements.ts`, `packages/contract/src/schema/entitlement.ts`,
`packages/plugin-client-sdk/src/queries/account.ts`, `packages/plugin-ui-sdk/src/entitlement.tsx`.

### Notification producers

1. Release-day alerts to monitoring users are implemented (Order 13).
2. In-progress/on-hold nudges and “more episodes available” alerts are implemented (Order 14).

### Retention and metadata freshness

- Unused provider entities, genres and their children are collected by declared graph retention
  (Order 10). User links, events, typed references, active work and recent interest are roots.
- No job recomputes V1 library reasons or removes memberships automatically. **Accepted V2
  behavior:** membership persists until explicit removal; deleting the last event, review or
  collection entry must not remove it. Do not build a reason-based membership cleanup job.
  Graph collection treats library memberships as roots.
- Explicit enrichment refreshes successful provider data; entity interest only fills missing
  details/related data. Monitoring remains automatic; unmonitored successful data refreshes only
  on request. `providerCheckedAt` records successful canonical/inventory checks, not generic edits
  or translation. Future release delivery must refresh or defer stale candidates under its declared
  freshness window and require completed related inventory where needed. No daily reset is added.

### Collections and browse controls

- **Ordering:** `POST /collections/memberships/reorder` moves a member relative to an anchor or
  absolute end. Sparse integer ranks, on-demand respacing, collection-scoped locks, revision-fenced
  pages and immutable retry identities preserve order. The collection detail's unfiltered reorder
  mode uses shared drag/keyboard handles and haptics; ordinary member-field edits preserve position.
- **Browse controls:** entity browsers and collection detail use filters and sorts declared by each
  member type's schema, including Media lifecycle state, ratings, completion/activity/release dates
  and source, and Fitness exercise activity. Members of other types never match a domain filter and
  sort last. There is no random sort and no V1 filter preset.
- **Bulk membership:** shared SDK browser selection supports loaded items or every matching item
  minus exclusions, resolves IDs page by page and opens the kernel collection-members screen.
  Entity browsers and Fitness workout lists support bulk add; collection detail also supports
  bulk remove. This is implemented client behavior, not only batch APIs.
- **Collection reviews:** collection detail's **Reviews** action opens private review listing,
  creation, editing and deletion through the kernel screen/bridge. It shares the review composer
  and rating scale; public review visibility/comments/likes remain excluded.
- **Recommendations:** Order 15 ships a searchable, paged Media collection recommendations page.
  User home recommendations deliberately use the latest useful completion,
  rather than V1's random set of up to ten library sources with candidate oversampling and
  global fallback. Disabled views do not act as V1 enabled-media-lot recommendation filters.
- **Membership choices:** V1 learned possible string values after adds; V2 uses declared
  choices and does not expand them automatically.
- Default-name protection and automatic Watchlist/In-Progress/Completed/Monitoring edits are
  not missing generic collection CRUD. The replacement uses lifecycle state, library annotations
  and monitoring links. Migrated named collections can remain ordinary collections.

Evidence: `modules/collections/service.ts`, `packages/contract/src/modules/collections/contract.ts`,
`packages/ryotql-recipes/src/collections.ts`, `plugins/media/manifest/saved-views.ts`,
`plugins/media/shared/discovery-recipes.ts`, `crates/services/collection/src`;
`packages/plugin-client-sdk/src/browser/{controller.tsx,collection-actions.ts}`;
`kernel/client/src/modules/collections/{change-members,review-screen,review-editor}.tsx`.
Bulk UI commits: `85e3802ccc`, `5dc3976d3f`, `f6cf65ead0`; collection review commits:
`0aec6395b5`, `4971d70b45`. Their presence was checked in source; no new test run is claimed here.

### Custom media and history controls

- Owner-only custom-media/person/company/group editing uses the shared editor, declared outgoing
  links, and loaded entity/relationship baselines. Missing publish years derive from valid full
  publish dates on API creates/updates; explicit years survive date changes. Duplicate actions
  were deferred by product decision. Media editors own person/company credits; group editors own
  members. Custom shows and podcasts author seasons/episodes under fixed parents (see row 7).
- V1 custom `is_partial` inference is not a field to restore blindly: provider availability and
  related completeness now have separate stamps/statuses, and custom entities have no provider
  population.
- Media review creation and editing accept a rating, nonblank text, or both. Clearing text removes
  its spoiler flag; clearing both content fields is rejected, with deletion kept separate. The
  **Rate or review** composer shows rating first and spoiler controls only with text. Order 19
  implements the shared rating-scale preference, anime/manga positional reviews and reviews
  of shows, seasons, episodes and podcast episodes.
- Reviews can link one consumption event through `consumptionEventId`; referenced records show
  **Reviewed**. Kernel event-reference integrity clears links when their target is deleted.
  Watch/listen records can move to another episode within the same parent, refolding both subjects
  and clearing reviews' links to the moved record. `consumedOn` accepts up to ten ordered,
  case-insensitively unique sources. Progress supports a start day and optional time of day.
  Batch episode logs do not accept time spent. These are shipped Order 19 behaviors.
- Activity/review edit/delete and automatic completion repair are implemented. Source corrections
  can create, update, or invalidate derived completions across affected consumption cycles. Explicit
  completions survive inference; editing an automatic completion makes it explicit, and deletion
  suppresses that occurrence without deleting supporting history. Source-order keys settle same-time
  lifecycle interpretation without reinstating V1 episode-position import sorting. Corrections are
  silent; later provider changes do not rewrite retained past completion evidence. See row 1 for validation.
- Show/podcast next-up and paged episode/season progress are implemented. Their cycle-aware
  rules intentionally differ from V1's “next after latest history position” and lifetime
  times-seen tree. Anime/manga expose the latest position; Order 19 adds manga volume runs,
  next-volume suggestions, completion at the volume total and separate volume analytics.
- Independent Anime/Manga item occurrences use `item-complete` with an episode/chapter/volume
  position. Migration/import preserve repeated original occurrences as distinct source records;
  these are not synthesized intermediate progress. They contribute their own consumption facts
  without advancing cumulative progress or triggering title completion, and support history
  display, edit/delete, analytics and review links. Ordinary progress logging remains cumulative.

Evidence: `plugins/media/shared/{media-entity-editors,media-review-operations,anime-recipes,manga-recipes}.ts`,
`plugins/media/client/entity-editor/page.tsx`, `plugins/media/shared/media-activity-operations.ts`,
`plugins/media/README.md` (Operations and Lifecycle),
`crates/services/miscellaneous/{metadata-operations,entity-user-details}/src/lib.rs`,
`plugins/media/manifest/schemas/entity.ts`, `apps/server/src/migrations/seen-mapping.ts`.

### Analytics and upcoming feeds

- The Order 16 Analytics destination replaces V1 analytics with Media consumption counts and
  type-specific quantities, Fitness reps/weight/distance/rest/calories/bests, per-hour activity,
  exercise/muscle/equipment rankings and day/week/month/year grouping, read from grouped RyotQL
  aggregates. No `daily_user_activity` table exists. The follow-up redesign passes Order 16 acceptance.
- **Covered:** Analytics **Save image** exports the active Media/Fitness report as PNG (Order 20),
  including displayed values, native chart SVGs, legends and loaded table rows. Shared SDK report
  composition and the generic browser/native file-saving path avoid duplicate metrics or domain
  behavior in the kernel. Pending/error/retry feedback and image validation are covered separately
  from Order 16.
- Calendar and the upcoming feed are built (row 11). The home **Upcoming** rail covers every
  dated Media source with a days-ahead window and one-per-title deduplication. V1's alternative
  "next N items" mode is not reproduced: the rail always shows the soonest 20 in the window.
- Recently-consumed debounce information is not exposed as a user flag. Do not conflate this
  with paged activity/history, which exists.

Evidence: `crates/services/statistics/src`, `crates/utils/dependent/analytics/src/lib.rs`;
`plugins/media/shared/{activity-recipes,upcoming-recipes}.ts`;
`plugins/fitness/shared/*recipes.ts`; `packages/kernel-renderers/src/calendar.tsx`.

### Media metadata and video decisions

- **Original language — covered (Order 21):** TMDB and TVDB movies/shows populate optional
  canonical `originalLanguage` values, read by summary recipes and displayed in detail facts using
  shared language names. Migration retains nonblank values for those retained source/type
  combinations. Missing source data stays absent; unrelated media types and translation/interface
  settings do not supply original-language values.
- **Trailers/videos — excluded:** the owner declined this port on 2026-11-14. V2 Media has images
  but no replacement for V1's embedded video tab or provider trailers. Media video fields are not
  migrated; the generic managed-asset inventory must not be read as preserving those omitted
  fields. Fitness video attachments remain supported.

Evidence: `crates/providers/{tmdb,tvdb}/src/{movies,shows}.rs`,
`crates/frontend/app/routes/_dashboard.media.item.$id._index.tsx`,
`plugins/media/manifest/schemas/property.ts`,
`plugins/media/shared/original-language.ts`, `packages/languages`,
`apps/server/src/migrations/{original-language-mapping,metadata-mapping,person-mapping-entity-sql,metadata-group-mapping}.ts`.

### Account and preference differences

- Account settings offer self-service display-name editing. Admin rename-on-behalf is excluded
  by agreement. V1 roles/last-admin deletion guard do not apply to the
  server-token admin model. V1 onboarding-tour state is not the V2 account-bootstrap marker
  or server-selection onboarding flow.
- Preserved or replaced preferences include language, rating scale, reporting timezone,
  integration disablement, Media NSFW, per-type “where you consume”, Fitness units/rest/timers,
  source visibility and saved-view navigation. Hiding a view does not disable domain processing or recommendation eligibility.
- V1 landing path, list page size, disable-reviews/videos/watch-providers,
  navigation-animation toggle, configurable dashboard sections and per-provider language
  selection have no matching server preference contract. V2 adds device appearance and
  workspace/home choices; these are not exact migrations of those old controls.
- V1 exercise `exclude_from_analytics` is explicitly omitted by migration. Exercise merge
  accepts custom or provider-backed merge-from sources with matching exercise kinds. It moves
  only the caller's history, notes, collection memberships and template references; shared
  provider metadata and other users' data remain unchanged. The owner approved this capability
  and declined the other proposed ports on 2026-11-10.
- The V1 workout-detail media-consumption panel remains absent. Its source query and UI are in
  `crates/utils/database/src/lib.rs` and
  `crates/frontend/app/routes/_dashboard.fitness.$entity.$id._index.tsx`; current V2 workout details
  are in `plugins/fitness/client/workout/screen.tsx` and `plugins/fitness/shared/workout-details-recipes.ts`.

Evidence: `crates/models/user/src/lib.rs`,
`packages/contract/src/schema/user-preferences.ts`, plugin user-settings declarations,
`kernel/client/src/routes/_authenticated/settings/{account,preferences}.tsx`,
`plugins/fitness/backend/operations/exercise-merge.sandbox.ts`.

### Asset lifecycle

- Object deletion, byte streaming, stat, managed ownership and unreferenced cleanup exist.
  Public arbitrary S3 delete/list/metadata operations are not the managed-asset contract.
- V1 deleted removed custom-entity S3 assets while updating. V2 has no client-requested deletion:
  a server collector rechecks every managed asset's references 24 hours after registration and
  every 24 hours after that, then retires, deletes and forgets unreferenced assets. Automation
  history and other retained records keep assets referenced; the grace period protects in-flight
  work and open editors.
- S3 prefix listing, custom S3 metadata read/write and a bucket-accessibility probe are absent
  from `platform/storage/s3.ts`. Backup listing and metadata are database-owned now, so those
  old internal helpers are not all standalone user-feature gaps.
- Upload/download URLs use 15-minute windows; V1 used 10-minute writes and 2-minute reads.
  Current upload limits are 50 MiB normally and 1,088 MiB for temporary ZIPs, not one universal
  50 MB cap. Limits are constants, not V1's configurable max-file-size setting.

Evidence: `modules/assets/{uploads/intents,storage/managed-assets,storage/managed-asset-collector,storage/object-storage}.ts`,
`packages/contract/src/modules/assets/upload-policy.ts`,
`crates/services/file-storage/src/lib.rs`.

### Instance configuration

Already present: SMTP sender/mailbox and credentials (`SERVER_SMTP_*`), Pro key,
registration/local-auth/OIDC controls, demo user, telemetry opt-out, Umami host/website ID,
port, timezone, storage paths/S3 credentials, frequent/infrequent schedules, dispatcher
disablement, and Media provider credentials/progress threshold. Do not leave these in an
“unverified/missing” list.

Additional current controls include `SERVER_DISABLE_NOTIFICATIONS`,
`SERVER_DISABLE_PUBLICATIONS`, the `SERVER_ASSISTANT_*` provider/model/token-limit settings,
`SERVER_EGRESS_ALLOWED_NETWORKS`, and the `SANDBOX_*` memory/concurrency/isolation settings.
Private-network integrations and other outbound callers need explicit network allowances;
link-local/metadata, multicast and unspecified destinations remain blocked. The server `TZ` setting
controls plugin cron schedules; account reporting timezone separately controls reporting windows
and scheduled release-notification days.

No matching operator setting was found for V1's login-token lifetime, password-strength
validation toggle, dashboard announcement, provider image-size preference, configurable
max upload size, host binding or startup sleep. Auth now uses short access tokens and refresh
tokens; host defaults to `0.0.0.0`. V2 scheduler phrases/cron tiers and dispatcher disablement
are not V1's global stop-all-background-workers switch. These are operator choices, not missing
login/upload functionality: for example, uploads work with fixed limits, and authentication works
with its current token policy. Restoring any knob needs a current operational requirement.
CORS/auth proxy behavior is redesigned; the GraphQL playground and its config setting are obsolete.

Evidence: `crates/config/definition/src/lib.rs`,
`kernel/backend/src/platform/config/definition.ts`,
`kernel/backend/src/platform/egress/address-policy.ts`,
`plugins/media/manifest/config.ts`, `modules/accounts/auth/README.md`.

## Excluded and deliberately replaced contracts

Absence alone is not proof of product intent. The following retain the previous analysis's
exclusions or have explicit current migration/design evidence:

- **Collection collaborators and whole-account access links:** no V2 shared-editing or public
  profile contract. Read-only sharing uses live/snapshot publications of kernel selections or
  owned published user pages; admin impersonation has a separate working replacement.
- **Public/private review visibility, cross-user reviews, comment threads and likes:** events
  are user-owned; migration omits visibility and comments. Actor-only review notification is
  not a port of the old public-review audience.
- **Media trailers/videos:** explicitly excluded by the owner on 2026-11-14, including the Media
  video tab, provider trailer mappings and Media video fields. Fitness videos are a separate
  supported feature.
- **Manual partial-state flag:** provider population/related status and explicit enrichment refresh
  replace it without invalidating saved data first.
- **V1 Generic JSON wire formats:** replaced by owner-qualified Data JSON and deterministic
  account backups. Removed `generic_json` integrations are reported/skipped in V1 migration.
- **V1 default-collection identity:** Owned/Monitoring use annotations/links and lifecycle
  lists are derived. No requirement follows to forbid renaming an ordinary collection because
  it has a V1 default name.
- **V1 destructive workout replay, calendar materialization, application-cache schema and
  eager exercise-library download:** replaced by projections, query sources, current caching
  and on-demand providers. Their specific missing output behaviors remain listed above.

## Migration inventory is separate from runtime parity

`apps/server/src/migrations/README.md` and its mapping files are the authority for upgrades.
They migrate referenced media/provider entities, custom entities, episodes, genres, ordered
credits, collections/member schemas, library/owned/monitoring links, seen history/reviews,
workouts/templates/sets, measurements, managed assets, integrations, channels and selected
preferences. Watchlist memberships also seed backlog events; Media memberships seed library
events. A final pass queues Media/Fitness fold rebuilds for enabled migrated users; derived
statistics and projections are rebuilt after startup without historical hook replay.
V1 `seen.review_id` links
map to a review's `consumptionEventId` and the kernel event-reference index when a compatible
consumption event exists on the reviewed entity. Shared or unresolved links are reported as
`review-consumption-shared` or `review-consumption-unresolved`; they are not a blanket omission.

Important omissions/changes include old passwords/sessions/TOTP, admin role, access links
(recreate them as publications), unreferenced provider data, translations, stale watch-provider data, provider-only suggestions,
review visibility/comments, removed Generic JSON integrations, automation/notification
history, and preferences without current equivalents. Migration preserves or reports anomalies;
it does not replay historical notification hooks. Losing old sessions or a cached translation
does not mean runtime login or translation is unimplemented. Conversely, a migration mapping
does not prove that its runtime editor or notification producer exists.

Media trailers/video fields are also omitted and will not be ported. Order 21 preserves actual
retained original-language values for TMDB/TVDB movies and shows only. Independent numbered
Anime/Manga completions migrate as `item-complete` events,
preserving each original occurrence separately from cumulative baselines and title completions.

## V1 public-operation coverage index

This index accounts for **117 resolver methods across 18 resolver modules**, including one
debug-only mutation (116 without it). Names are the Rust snake-case names; GraphQL exposes
their lower-camel-case forms. Every row refers to the corresponding
`crates/resolvers/<module>/src/lib.rs`. Status details are in the inventories above.

| Resolver module                   | Queries                                                                                                                                                                                                    | Mutations                                                                                                                                                                                                                                                                             | V2 disposition                                                                                                                                                                       |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `custom`                          | —                                                                                                                                                                                                          | `create_custom_exercise`, `update_custom_exercise`, `create_custom_metadata`, `update_custom_metadata`, `create_custom_metadata_group`, `update_custom_metadata_group`, `create_custom_person`, `update_custom_person`                                                                | Schema-declared entity editor and plugin commands, including custom seasons/episodes and media-side credits.                                                                         |
| `fitness`                         | `user_workout_templates_list`, `user_workout_template_details`, `user_exercises_list`, `user_workouts_list`, `exercise_details`, `user_workout_details`, `user_exercise_details`, `user_measurements_list` | `create_or_update_user_workout_template`, `delete_user_workout_template`, `create_or_update_user_measurement`, `delete_user_measurement`, `create_or_update_user_workout`, `update_user_workout_attributes`, `delete_user_workout`, `update_user_exercise_settings`, `merge_exercise` | Fitness recipes/screens and operations; merge/settings differences above.                                                                                                            |
| `user/services`                   | `user_metadata_recommendations`, `user_integrations`, `user_notification_platforms`                                                                                                                        | `create_or_update_user_integration`, `delete_user_integration`, `create_user_notification_platform`, `update_user_notification_platform`, `delete_user_notification_platform`, `test_user_notification_platforms`                                                                     | Discovery recipe plus integration/channel commands and catalog reads.                                                                                                                |
| `user/authentication`             | `get_oidc_redirect_url`, `user_by_oidc_issuer_id`                                                                                                                                                          | `complete_oidc_login`, `register_user`, `login_user`, `logout_user`, `generate_auth_token`, `verify_two_factor`, `initiate_two_factor_setup`, `complete_two_factor_setup`, `disable_two_factor`, `regenerate_two_factor_backup_codes`                                                 | Hosted Better Auth/OAuth/OIDC/API keys; no public arbitrary issuer-ID user lookup replacement.                                                                                       |
| `user/management`                 | `users_list`, `user_details`, `user_access_links`                                                                                                                                                          | `delete_user`, `reset_user`, `update_user`, `update_user_preference`, `get_password_change_session`, `set_password_via_session`, `create_access_link`, `process_access_link`, `revoke_access_link`, `generate_user_impersonation_link`                                                | Account/auth and Instance Admin; self-service display-name editing shipped; access links reshaped as publications (Order 18); V1 roles and admin rename-on-behalf excluded.          |
| `exporter`                        | `user_exports`                                                                                                                                                                                             | `deploy_export_job`                                                                                                                                                                                                                                                                   | Backup runs, export and download.                                                                                                                                                    |
| `file-storage`                    | `get_presigned_s3_url`                                                                                                                                                                                     | `presigned_put_s3_url`, `delete_s3_object`                                                                                                                                                                                                                                            | Managed upload intents/downloads/cleanup; no arbitrary bucket authority.                                                                                                             |
| `importer`                        | `user_import_reports`                                                                                                                                                                                      | `deploy_import_job`, `delete_user_import_report`                                                                                                                                                                                                                                      | Import source/run/issue catalogs and start/delete/cancel/failure-download commands.                                                                                                  |
| `collection`                      | `user_collections_list`, `collection_contents`, `collection_recommendations`                                                                                                                               | `create_or_update_collection`, `delete_collection`, `reorder_collection_entity`, `deploy_add_entities_to_collection_job`, `deploy_remove_entities_from_collection_job`                                                                                                                | Collection recipes/CRUD/member commands, bulk browser selection, private collection reviews and server-owned reordering with client controls; Media collection recommendations page. |
| `statistics`                      | `user_analytics_parameters`, `user_analytics`                                                                                                                                                              | —                                                                                                                                                                                                                                                                                     | Not migrated; Order 16 Analytics computes from canonical history.                                                                                                                    |
| `miscellaneous/metadata`          | `metadata_details`, `user_metadata_list`, `user_metadata_details`, `user_entity_recently_consumed`                                                                                                         | `merge_metadata`, `disassociate_metadata`, `mark_entity_as_partial`                                                                                                                                                                                                                   | Media/entity recipes and user-data commands; debounce flag absent, partial flag replaced.                                                                                            |
| `miscellaneous/media-translation` | `media_translation`                                                                                                                                                                                        | `deploy_update_media_translations_job`                                                                                                                                                                                                                                                | Language-scoped entity resolution and durable translation work.                                                                                                                      |
| `miscellaneous/tracking`          | `user_calendar_events`, `user_upcoming_calendar_events`                                                                                                                                                    | `delete_seen_item`, `update_seen_item`, `deploy_bulk_metadata_progress_update`                                                                                                                                                                                                        | Calendar sources, home Upcoming rail and activity commands; edit/delete are implemented.                                                                                             |
| `miscellaneous/system`            | `core_details`                                                                                                                                                                                             | `expire_cache_key`, `deploy_background_job`, `deploy_update_media_entity_job`, `generate_log_download_url`, `development_mutation` (debug only)                                                                                                                                       | System config/catalogs, owning schedulers, explicit provider enrichment, admin logs; no general cache/job control; test support replaces development-only hooks.                     |
| `miscellaneous/social`            | `person_details`, `user_person_details`, `user_people_list`                                                                                                                                                | `create_or_update_review`, `delete_review`, `create_review_comment`                                                                                                                                                                                                                   | Creator recipes/screens and private review commands; public/comment features excluded.                                                                                               |
| `miscellaneous/search`            | `metadata_search`, `people_search`, `metadata_group_search`, `trending_metadata`, `metadata_lookup`                                                                                                        | —                                                                                                                                                                                                                                                                                     | Provider operations, Media trending/home and integration metadata lookup.                                                                                                            |
| `miscellaneous/filter_preset`     | `filter_presets`                                                                                                                                                                                           | `create_filter_preset`, `delete_filter_preset`, `update_filter_preset_last_used`                                                                                                                                                                                                      | Saved-view CRUD/clone/visibility/order and URL filters; Fitness picker has device-local presets. Not the same context-keyed, last-used-ranked preset/quota contract.                 |
| `miscellaneous/grouping`          | `metadata_group_details`, `user_metadata_groups_list`, `user_metadata_group_details`, `genre_details`, `user_genres_list`                                                                                  | —                                                                                                                                                                                                                                                                                     | Group/genre entity graph and recipes; genre filter/picker works, standalone genre list/detail UI absent.                                                                             |

V1's `crates/resolvers/router/src/lib.rs` adds HTTP playground/config, temporary multipart
upload, integration webhook and single-use log download handlers. V2 replaces these with
system config, owned upload intents, durable webhook ingress and admin log tickets; the
GraphQL playground is not retained. Companion extension/Kodi transport is accounted for
in the integration inventory, not an additional GraphQL port.

## Existing validation coverage to use for future ports

These suites existed in the audited tree; they were **not run** for the original document-only
audit. Later implementation runs are recorded separately above:

- API Media: `e2e/src/api/plugins/media/{activity-log,calendar-sources,discovery-recipes,activity-recipes,media-genres,lifecycle-query-recipes}.test.ts`, plus `events`, `imports`, `integrations` and `media-monitoring` suites.
- API Fitness: `e2e/src/api/plugins/fitness/{workout-editor,workout-records,exercise-details,exercise-notes,measurements,workout-templates,preferences,calendar-sources}.test.ts` and import suites.
- Browser: `e2e/src/browser/{media-custom-entity,collection-detail,calendar,backups,notification-channels,god-mode-logs,god-mode-impersonation,two-factor}.test.ts` and Media/Fitness interaction suites.
- Kernel: service suites under `modules/{entities,events,collections,imports,integrations,backups,notifications,instance-admin}`; provider/parser/operation and shared-recipe suites in both plugins.

Future updates should cite the actual owner, producer, read recipe and client consumer.
Mark an intentional change only when there is design/migration evidence or an explicit
product decision; otherwise retain it as a documented difference.
