# Shared pages — architecture and implementation plan

Proposed design for the greenfield rewrite. Move lasting decisions into the owning READMEs as
each piece lands. Retire this plan after the release gates pass.

[Sources](#1-sources-and-disclosure) · [Storage](#2-persistence-and-consistency) ·
[Refresh](#3-refresh-withdrawal-and-deletion) · [Access](#4-http-and-access-control) ·
[Rendering](#5-images-and-custom-rendering) · [Backups](#6-backups-and-upgrades) ·
[Implementation sequence](#7-implementation-sequence)

## Start here

**A visitor can read only what the owner has published.** Resolve selections under the owner's
authority at preparation time. Store the approved values and images independently of their
sources. Give a visitor access to one published page, including only its current sections and
their permitted resources. A visit cannot run an owner's query, wake a refresh job or establish
a signed-in identity.

Build the first complete flow around one manually updated collection and one unlisted link.
Prove preview fidelity, link recovery, withdrawal, deletion and restore before adding automatic
updates or executable presentations. The same page model then supports a single review, a public
profile with several sections and an interactive visualization created with Ryo.

### Product boundaries

| Decision   | Behavior                                                                                                                                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Community  | One active page per account. One item or collection, one standard section, manual updates and one unlisted link. Full visitor browsing, preview, copying, revocation and withdrawal. Drafts consume no slot.                                     |
| Pro        | Multiple pages and independently labeled links with optional expiry, filtered selections, automatic updates, composed pages, customization, public addresses, optional embeds, custom presentations and Ryo-assisted composition.                |
| Pro lapses | Existing pages and links stay readable. Pause automatic refresh. Keep preview, link recovery, revocation, disclosure reduction, unpublishing and deletion available. Let the owner designate one eligible page to maintain under Community.      |
| Instance   | Serve from the configured instance address. `SERVER_DISABLE_PUBLICATIONS` blocks publishing, refresh and all visitor access without deleting content. Keep owner withdrawal available. Operators arrange reachability as they do for MCP.        |
| Later      | Consider RSS or Atom for public pages. Keep hosted delivery possible by keeping visitor data self-contained. No relay, hosting service, separate domain setup, collaboration, feeds, imports into other accounts or social network in this work. |

### Runtime boundaries

```text
Owner or authorized draft author  →  private page definition
                                              ↓
Owner preparation or approved refresh  →  source readers  →  field and asset projection
                                                                       ↓
Owner preview  ←  prepared content, private until approval  ←  staged typed datasets
                            ↓
       owner approval or matching automatic update policy
                            ↓
             atomic switch of published references
                            ↓
Public address or unlisted grant  →  published page reader  →  standard visitor UI
                                                            →  isolated custom section
```

The owner interface and the visitor UI share the content renderer. Give them separate data
adapters. The visitor adapter has no dependency on the authenticated client, plugin query
execution, account preferences or the owner's navigation. A logged-in owner visiting a link
gets exactly the same result as a stranger.

## 1. Sources and disclosure

Use [manifest declarations](packages/contract/src/modules/plugins/manifest.ts) and
[definition validation](packages/definitions/src) to describe the available sources. Resolve
effective installations through the [catalog](kernel/backend/src/modules/definitions).
Persist publishing declarations with the other definition sections. Use exact local installation
identity for ownership and scope. Display names never select sources.

| Source                           | Private input                                                                   | What is eligible for projection                                                                                                                                                                                                           |
| -------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Item, explicit set or collection | Item references or membership, order, selected collection fields                | Per-type publishing projections. For an explicitly selected item without a declaration, offer name and type only with a visible preview. Never infer other fields.                                                                        |
| Filtered view                    | Built-in view identity, bound arguments, search, filters and ordering           | Resolve matching IDs using the [derived selection](packages/definitions/src/saved-view-queries.ts), then use the same item projections. Never copy the owner's display row.                                                               |
| Declared plugin query            | Exact declaration, named output, owner-bound parameters, selected fields        | A document or computed query projected to one or more named datasets. Expose only explicitly mapped output fields.                                                                                                                        |
| Personal tracker                 | Account, tracker, selected items or entries, field identities, optional summary | A first-party reader in [Applications](kernel/backend/src/modules/applications/README.md) projects approved answers. Separate consent for item names, photos, dates and precise locations. No Journal defaults or inherited agent grants. |
| Authored content                 | Heading, formatted text, image or divider                                       | Restricted structured text and managed images. Reject active markup, executable URLs and arbitrary styles.                                                                                                                                |

For mixed collections, preserve order across types. Show exclusions and counts before approval.
A collection or dynamic rule never opts unknown types into the minimal fallback. Let the owner
explicitly include such items individually. New fields, types and replacement fields that reuse a
label start excluded. Bind collection fields to their definition and identity. A removed and
recreated field must not inherit consent through a reused key.

### Plugin contract

Provide authoring helpers through Plugin Kit. Use Effect Schema for strict, reusable wire types
in `packages/contract`, deriving types and decoders from the declarations. Keep the domain
examples below in their plugins. These are proposed records, independent of authoring syntax.

| Record             | Required information                                                                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source declaration | Local name, translated label, item projection or named query outputs, fixed arguments, configurable inputs, field declarations, entitlement and allowed presentations |
| Field declaration  | Stable key, source expression or output, value type, display label, units and formatting where relevant, required or optional, default inclusion                      |
| Section definition | Stable section identity, source reference, selection, selected keys, chosen and allowed presentations, update policy, owner-authored text                             |
| Prepared dataset   | Field descriptors, ordered typed rows, page-local references, authorized asset references and any required label translations                                         |
| Presentation       | Built-in kind and validated field bindings, or a dedicated custom export with a compatible built-in fallback                                                          |

Support text, formatted text, numbers, booleans, dates, instants, single and multiple choices,
images, links and locations. Model nulls explicitly. Keep units and date precision. Support
related datasets with local references when a routine or similar source needs them. Reject
untyped JSON, extra properties, dangling references and references into other sections. Keep
data flat for the common case. Tables, grids, lists, charts, galleries and statistics derive
their controls from eligible fields. An approved detail view consumes the same data.

Build and ingestion both validate projection roots, result names, field kinds, argument bindings,
dependencies, renderer exports and fallback requirements. Validate values again at capture.
Treat [entity presentation selections](packages/contract/src/modules/plugins/presentation.ts)
as possible inputs only. For example, [Fitness](plugins/fitness/shared/entity-presentations.ts)
can include a comment in its entity selection. Publishing needs its own allowlist.

**Example to implement.** Use [Fitness analytics](plugins/fitness/shared/analytics-recipes.ts)
with `analytics-trend`, output `workoutTrend` and fixed `metric = workouts`. Publish the
period and count. Omit other outputs, processing state, observations and owner parameters.
Changing the metric to calories requires approval even though the result still contains a number.
For Media, share owned movies using the selection predicate while keeping purchase details private.

### Approval is about meaning

Store the approved rule privately. Include the exact selection, time semantics, field identities
and meanings, fixed and configurable arguments, source expressions and relevant executable
dependencies. Record a deterministic digest of these inputs to compare at refresh. Resolve relative
dates at execution using one supplied clock and the owner's reporting settings. Keep absolute
ranges fixed. A change in a dependency that can alter disclosure requires review. Ignore unrelated
catalog edits and unselected additions when that independence can be established.

A type check cannot prove that a computed result is safe. Include the relevant script and
transitive code identities in approval. If the dependency set cannot be isolated, require review
on any change to that code. Restrict publishing computations to approved data reads and the
execution clock. Deny secret config, integration credentials, outbound requests, writes and
unrelated host capabilities. If those restrictions cannot be enforced for a source, keep it
ineligible. Show every disclosed value through a standard inspection view, including fields a
custom component chooses to hide. Automatic approval covers future values under the same rule.

Keep the renderer identity separate from the data rule. If its code or executable dependencies
change, serve the approved fallback until the owner reviews the new renderer. This protects a
manual page from silently adopting new executable behavior. No new archive compatibility marker.

## 2. Persistence and consistency

Use PostgreSQL and [backend transaction conventions](kernel/backend/README.md). Add the schema
under `kernel/backend/src/schema/tables`, register it in `combined.ts` and use the backend
Drizzle generation path. One owning repository per table. These are proposed logical records.

| Record                            | Contents and lifetime                                                                                                                                                                                                         |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shared_page`                     | Account, private editable definition, edit revision, current published edition or null, access generation and last publication time. The draft can change without changing the live definition.                               |
| `shared_page_edition`             | Immutable ordered sections, approved private definitions and references to prepared datasets, page appearance and visitor metadata. Staged, current or awaiting cleanup. Only the current edition is addressable by visitors. |
| `shared_dataset` and `shared_row` | Immutable dataset descriptors, digest and count. Rows keyed by dataset and ordinal with an opaque item reference. Keep rows individually pageable. Reuse unchanged datasets across editions of this page only.                |
| `shared_asset`                    | Dataset or page-scoped binding from a local image reference to a managed derivative. Keep the original locator private.                                                                                                       |
| `shared_source_reference`         | Private reverse index for affected sections, direct records, consumed assets and broader scopes for derived content. Used for deletion, restriction and refresh decisions.                                                    |
| `shared_section_refresh`          | Live section identity, approved rule identity, next evaluation, last success, retry state and suspension reason. Independent of draft edits.                                                                                  |
| `shared_link`                     | Page, optional label, lookup digest, encrypted secret, expiry, revocation and last successful exchange. Short-lived visitor grants use existing transient storage.                                                            |
| Public address                    | Account handle, optional profile page and per-account page paths. Enforce uniqueness after normalization and reserve routing names. Bind current addresses only at publication.                                               |

Use composite ownership constraints to prevent cross-account or cross-page dataset and asset
bindings. Index current page ownership, due refresh times, reverse references, link digests,
addresses and ordered row access. Keep stable per-page item references across refresh for retained
items. Never recycle a removed item's reference for another item. Explain and measure query plans
on large selections before adding more search indexes.

### Prepare, approve, publish

1. Save draft changes with an expected edit revision. Bind a preparation to the owner, page,
   draft revision, current edition, access generation and source evidence. Queue expensive work.
2. Read as the owner with existing [RyotQL](kernel/backend/src/modules/ryotql/README.md)
   recipes or the private tracker reader. Capture one clock. For document reads use a consistent
   snapshot within a bounded database operation. For longer captures check source revisions
   between batches and again before promotion. Never hold a transaction across scripts or I/O.
3. Follow every cursor, including short pages. Restart on stale evidence. Require a complete
   result for related datasets. Reject incomplete includes or project them as pageable datasets.
   Validate and stage in bounded batches. If a computation cannot prove completeness, fail with
   an actionable reason. Never truncate. Enforce job, row, storage and time budgets independently
   of the subscription tier.
4. Preview the staged edition through the visitor renderer and a first-party preview reader.
   Show the audience, changes, exclusions, all fields and whether new matches will appear.
   The approval command names the staged edition. Never rerun a query between approval and commit.
5. Resolve entitlements before locking. In a short transaction serialize competing publications
   for the owner, lock the page and recheck account eligibility, current edition, edit revision,
   access generation, source evidence, restrictions and Community capacity. Refuse stale approval.
   Switch the current edition and address, issue the first link if needed and schedule refreshes
   atomically. Retried commands must not create extra links or use another Community slot.
6. Expire abandoned previews. Collect superseded editions and unreferenced datasets in bounded
   batches. Count staged work against quotas. Prevent cleanup racing a promotion or a backup.
   Keep the published copy while a replacement is pending, subject to withdrawal rules.

**Concurrency example.** A draft adds a chart while the live movie section refreshes. The refresh
uses only the approved movie rule. It may replace that section using the latest compatible live
edition. It cannot publish the chart. Rebase unchanged sections before preview or ask the owner to
review again if the prepared edition was superseded. Any withdrawal wins over queued work.

## 3. Refresh, withdrawal and deletion

Use the existing [job queue](kernel/backend/src/platform/jobs/README.md) with one key per page
and section. A job reads the latest approved rule when claimed. Coalescing retains the first queued
payload, so store pending changes durably in the database. Recheck the approved rule and access
generation on completion. If the section changed, discard the result. If a different section
advanced, merge against the current edition under the page lock. Skip unchanged data by digest.

Start with a bounded scan of due automatic sections on frequent cron, fair ordering, retries with
backoff and explicit **Refresh now**. Target a few minutes under normal load. Compute calendar
boundaries in the reporting time zone. Keep automatic and manual sections independent. Match
[computed query execution](kernel/backend/src/modules/plugins/queries/computed.ts) to the workload
by routing captures to the background lane. Ordinary interactive reads keep their current lane.

Use transaction-scoped invalidation for privacy-sensitive changes, with a generation check
covering in-flight captures. Use direct membership and entry revisions where sufficient. A
collection order revision misses [metadata-only changes](kernel/backend/src/modules/collections/README.md).
For uncovered inputs, capture a broader account or global change generation in the writing
transaction and compare it before promotion. Prove coverage for each source before enabling it.
Do not depend on broadcasts. The [signal scheduler](kernel/backend/src/modules/signal-schedules/README.md)
currently prunes `data_change` using its own readers. Sharing that log later requires joint retention
and coverage for tracker writes, preferences and restrictions.

| Event                                                         | Required result                                                                                                                                                                                     |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Normal source edits or additions                              | Manual copies remain fixed. Automatic sections update on their next run within the approved rule.                                                                                                   |
| Removal from a selection                                      | Manual copy remains. Invalidate removed automatic content at commit. If precise removal is unavailable, withdraw the affected automatic section until rebuilt.                                      |
| Refresh fails or changes meaning                              | Preserve the previous approved data only while it is still permitted. Surface the last successful refresh and retry or review action.                                                               |
| Source deleted or plugin removed                              | Keep manual data and its fallback. Withdraw affected automatic sections. Missing custom code alone selects the fallback.                                                                            |
| Sensitive record deletion                                     | Show the owner affected copies and offer immediate removal. For aggregates without row-level provenance, identify potentially affected sections and withdraw whole sections when removal is chosen. |
| Hide, administrative restriction or explicit field withdrawal | Block affected output on the next request, including details, totals, images, previews and public metadata. Withdraw the section if redaction changes derived values. No stale job can restore it.  |
| Revoke one link                                               | Invalidate that link and its grants. Keep other links working.                                                                                                                                      |
| Stop sharing                                                  | Clear live access and addresses, invalidate all links and grants, cancel refresh and preserve a private draft. Republishing creates fresh access.                                                   |
| Disable account or instance sharing                           | Deny visits and block publication immediately. Retain content. Treat retirement as disabled and purge account-owned data on reset or deletion.                                                      |

Implement immediate withdrawal as an access change under the same transaction as the triggering
write. Call a generic port from lower-level writers to avoid a reverse dependency. If narrowing
cannot complete synchronously, deny the affected section first and queue regeneration. Keep draft
edits separate. Provide an explicit **Remove from published page** action for immediate redaction.
An older draft must require fresh approval to reintroduce it. Previously downloaded copies and
third-party social previews cannot be recalled.

## 4. HTTP and access control

Define separate groups in [the HTTP contract](packages/contract/src/contract.ts). Routes decode
and call one service handler. Operation names below describe the proposed boundary.

| Caller           | Operations                                                                                                  | Authority                                                                                                                                                                                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner            | List and edit drafts, prepare, inspect, approve, refresh, withdraw, delete, manage addresses and links      | Require first-party owner access for private content and privileged commands. Apply demo, mutation, entitlement, application and lifecycle rules.                                                                                                         |
| Ryo or MCP       | Discover permitted sources, compose draft changes, request preparation and return an owner review reference | Use the [agent registry](kernel/backend/src/modules/agent-tools/README.md) and existing per-write approvals. Limit to caller-authorized draft content. No unpublished tracker access, approval token, publication, audience expansion or secret recovery. |
| Unlisted visitor | Exchange a secret, read page, browse, open item, fetch permitted bytes                                      | One active grant for a single link and page. No authenticated principal.                                                                                                                                                                                  |
| Public visitor   | Resolve public address, read the same content and optional embed                                            | Require current public visibility and address on every resource. No unlisted lookup by page ID.                                                                                                                                                           |

Use named internal RyotQL recipes for persisted reads. Add narrowly scoped catalog policies
for first-party private reads and a published-data reader restricted to the resolved live page.
Derive authority server-side. Do not expose these tables through ordinary kernel, plugin, agent
or admin documents. A kernel-only field alone is insufficient because API keys can use the
[kernel audience](kernel/backend/src/modules/ryotql/README.md). Follow the
[first-party credential check](kernel/backend/src/modules/applications/routes.ts). Secret
recovery is a dedicated command. Keep digests, encrypted values and internal source references
out of every public result and generic catalog.

### First end-to-end exchange

| Operation  | Input                                                                           | Result                                                                        |
| ---------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Save draft | Page if editing, expected edit revision, ordered definition                     | Page and new edit revision                                                    |
| Prepare    | Page and edit revision                                                          | Preparation reference. Follow readiness with a first-party recipe.            |
| Preview    | Preparation reference                                                           | Exactly the staged visitor content, with a separate owner-only change summary |
| Publish    | Preparation reference, expected live edition or none, audience, idempotency key | Current edition and first link reference when applicable                      |
| Copy link  | Active link reference                                                           | Owner-only secret URL for the system share sheet or clipboard                 |
| Exchange   | Opaque page reference and secret                                                | Expiring visitor grant bound to the link and access generation                |
| Browse     | Grant or public address, local section, allowed controls and optional cursor    | Published rows, local references and continuation scoped to this edition      |
| Revoke     | Owner's page and link reference                                                 | Idempotent withdrawal of that link                                            |

Include the audience and address in the preview. Reject a broader audience at publish time.
Mark read-only POSTs with the contract's read policy. Separate the first-party approval command
from agent write approval. No agent receives the owner-only review content through a tool result.

The visitor sends only opaque local references, pagination, search, approved sort and filter
values. Resolve these against typed published fields. Bind cursors to the page, edition, dataset
and controls. Reject stale cursors and reload. Filtering cannot widen the selection. Never accept
a document, source ID, plugin name, asset path or owner argument. Return indistinguishable
unavailable responses for missing or inaccessible resources. Bound reads and exchanges per
trusted address and link. Recheck authorization on every path, including HEAD, conditional and
range requests. See [OWASP authorization guidance](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html).

### Unlisted links

- Generate a random 256-bit secret. Use `/s/<opaque-page>#<secret>` and retain the fragment when
  sharing an item link. A [fragment](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment)
  stays out of the initial HTTP request. Serve generic metadata and prevent indexing.
- Store a unique SHA-256 lookup digest and a recoverable ciphertext using the existing
  [subkey encryption](kernel/backend/src/platform/config/plugin-config-encryption.ts) with a
  dedicated purpose and authenticated owner, page and link identity. Keep the instance key out of
  account exports. The server can recover active secrets. A full database compromise also exposes
  the persisted key. Delete recoverable ciphertext when revoking.
- Exchange via POST body. Replace the fragment in browser history after exchange. Keep the
  short-lived grant in memory and send it explicitly on reads, including host-fetched images.
  Retain the full link in memory only as needed for visitor copy actions. Never pass either value
  to custom frames, logs, telemetry or referrers. Use no-store responses and no-referrer policy.
- Proposed initial limits match the earlier product experience of one hour capped by link expiry
  and ten exchanges per minute per [trusted address](kernel/backend/src/modules/accounts/auth/README.md).
  Record the last exchange. Require reopening the full link when the grant is lost or expires.
  A content update may preserve the link. Switching audiences invalidates old access paths.

### Public pages and visitors

Register `/@handle`, `/@handle/path`, item routes, `/s/...` and opt-in public embed routes
before [the static SPA fallback](kernel/backend/src/boot/server.ts). Reserve route segments and
use unambiguous item URLs. Extend [Vite development routing](kernel/client/vite.config.ts) too.
Build a small visitor entry from `kernel/client`. Public HTML carries escaped metadata derived
only from the current public edition. Default to no indexing. Enable indexing explicitly, with
public social previews independent of indexing. Default to denying framing using the HTTP
[frame-ancestors directive](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors).
Only a dedicated embed response for a currently enabled public page may relax it. Recheck access
for embed reads. Previously public URLs must stop resolving when visibility narrows.

Show only owner-enabled layouts, search, filters, ordering, details and explicit cross-links.
Use SDK pagination, keyboard navigation and responsive UI. Format typed values in the visitor
locale. Keep original authored content intact. Store only referenced message translations needed
for durable labels and standard fallbacks, including a fallback locale. Use `Message` for system
text and errors. Keep the authenticated shell, account prompts and upsells out of the visitor entry.

## 5. Images and custom rendering

Materialize managed display images during preparation. Resolve admitted assets under owner
authority, use existing controlled egress for remote images and re-encode from pixels to strip
metadata. Never publish private originals, signed storage URLs, executable image content or arbitrary
remote URLs as image sources. Enforce [storage admission and retention](kernel/backend/README.md)
for staged and current copies. Serve only through a checked publication binding. A manual copy can
outlive its original. Withdrawal removes delivery rights before physical cleanup.

Standard presentations use shared UI SDK components. For Pro custom sections, add one explicit
publishing export to the existing compiler and [client artifact contract](packages/plugin-client-contract/README.md).
Compile only the export and permitted dependency closure into a distinct artifact. Do not issue
a grant to the plugin's ordinary artifact. Disclose that visitors can read the compiled code.
Omit source maps, unrelated catalogs, secret values and private modules. Verify actual outputs,
including prebuilt archives, at build and ingestion. Deliver through the same access checks as rows.

Mount one opaque [sandboxed iframe](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe)
per custom section with `srcdoc` and `allow-scripts`. Use the existing handshake and identity
checks with a restricted message set for appearance, locale, compact layout, height, approved
dataset paging and image bytes. Bind the channel to one section, edition and frame lifetime.
Disallow account capabilities, raw URLs, owner queries, native APIs, network access, forms,
popups and navigation. Bundle assets locally. No third-party map tile requests. Prove isolation
in a browser, including frame self-navigation and outbound requests. A sandbox attribute alone
does not establish every restriction. Keep the standard fallback if the required isolation cannot
be demonstrated. Never give a custom frame private inspection data beyond its selected dataset.

## 6. Backups and upgrades

Add ordered streamed page and dataset records to the [account backup](kernel/backend/src/modules/backups/README.md).
Preserve private drafts, last published definitions, materialized content, label translations,
fallbacks and referenced derivatives. Exclude links, grants, ciphertext, public address claims,
automatic approvals, jobs, transient previews and executable artifacts. Do not add a release or
protocol version. Follow the existing release-based archive upgrade path.

Validate and remap accounts, installations, source selections, fields, rows, relationships and
assets using bounded staging. Preserve detached manual copies when originals are gone. Reject
foreign bindings and unknown fields. Restore with all pages private, refresh paused and no
reserved addresses. Let the owner review and publish afresh. Whole-server disaster recovery is
different because it restores the database and encryption key. Document the possibility of
restoring older access state and how to disable visits while checking it.

## 7. Implementation sequence

Treat each numbered step as a reviewable change or small set of related changes. Keep incomplete
paths inaccessible to visitors. The first end-to-end milestone is step 3. Finish step 4 before
releasing it. Steps 6 and 7 can proceed independently after step 5. Step 8 integrates both.

### 1. Define and validate one source

- [ ] Add strict publishing declarations and prepared data schemas to `packages/contract`,
      helpers to `packages/plugin-kit`, and validation to `packages/definitions` and
      `packages/plugin-build`. Materialize declarations through kernel definitions.
- [ ] Build a neutral fixture with a public title, optional detail, image and deliberately
      unpublishable field. Add a Media projection separately. Keep kernel fixtures generic.
- [ ] Prove build and ingestion agree. Reject unknown fields, owner-only defaults masquerading
      as public outputs, missing fallback inputs and undeclared dependencies. Test output
      semantics with a source whose numeric field changes meaning.

### 2. Prepare a complete private collection

- [ ] Create `kernel/backend/src/modules/publishing`, its feature Layer, repositories, owner
      commands, scoped reads, generated migration and fallow ownership boundary. Wire through
      backend boot and server assembly. Add feature-owned layers for dependencies.
- [ ] Implement manual selection, staging, asset preparation, private inspection, expiry and
      cleanup. Cover mixed types, ordered membership, excluded fields and local item references.
- [ ] Prove a multi-page collection is complete and correctly ordered. Change membership, field
      values and access between batches. Reject inconsistent captures and stale approvals.
      Verify two accounts cannot inspect one another's preparation.

### 3. Deliver the first working share

- [ ] Implement atomic publication, Community admission, link issue, copy again, grant exchange,
      revocation, stop and republish. Wire the instance switch, logging exclusions and lifecycle
      gates. Add a semantic Share action to the authenticated collection UI and item menus.
- [ ] Build the owner dialog, visitor preview, basic Shared pages management, unlisted web
      entry, list and grid, search, sorting, details and pagination. Use the platform share sheet
      on native clients. Keep native content restrictions in force.
- [ ] In a fresh browser open the link, inspect every response and image, follow an item link,
      revoke, then retry with the original secret, grant, cursor and image reference. All fail.
      Race two first publications for one Community account. Exactly one can succeed.

### 4. Make the first release recoverable

- [ ] Implement streaming backup, restore, asset retention, abandoned-work cleanup, account
      retirement and administrator restrictions. Add archive fixtures and round-trip tests.
- [ ] Test restore without private plugin code available, loss of access during capture, storage
      exhaustion, interrupted cleanup, link-key recovery failure and restrictions during a visit.
      Verify restoring an account never exposes a page. Test on local and S3-compatible storage.
- [ ] Measure cold open, paging, capture time, peak memory and storage amplification on a small
      instance with a large mixed collection. Set documented budgets from these measurements.
      Verify that repeated visits invoke zero owner-source queries and zero plugin scripts.

### 5. Add Pro composition and automatic updates

Land these as separate increments. Exercise each source manually before enabling it for automatic
updates. This keeps a failure in one producer from holding up unrelated sources.

- [ ] Implement single-column pages, authored sections, appearance settings, draft comparison,
      reordering, duplication, removal, immediate withdrawal and per-section refresh. Provide
      blank, collection and Ryo starting points as each becomes available.
- [ ] Add filtered selections and compatible visitor controls. Use Media owned titles and a
      single review to exercise selection privacy and per-field opt-in.
- [ ] Add typed query outputs. Exercise Fitness analytics and a routine with related datasets.
      Verify aggregates omit unrelated metrics and routine references stay within the section.
- [ ] Add tracker projections through Applications. Test consent separately for answers, names,
      photos and locations. Validate sensitive deletion and removal of published copies.
- [ ] Register coalesced jobs and fair scanning. Verify relative date boundaries, restart,
      retries, refresh racing edits or withdrawal, plugin updates, a failed section alongside
      healthy ones, and Pro loss and recovery. Verify fresh tracker answers never reach agents.

### 6. Publish profiles and embeds

- [ ] Add handle claiming, profile designation, standalone public paths, public metadata,
      explicit indexing and embedding choices, multiple labeled links and per-link expiry.
- [ ] Test address conflicts, route collisions, public-to-unlisted transitions, stale metadata,
      third-party framing, expiry and independent revocation. Confirm a private page title never
      appears to an unauthenticated preview crawler.

### 7. Deliver isolated custom sections

- [ ] Implement compiler target, source policy, artifact checks, SDK props, restricted bridge,
      host and fallback. Exercise a private plugin with an interactive visualization and an
      independently readable built-in table. Validate multiple named datasets with a real routine.
- [ ] Verify no ordinary plugin bundle, unpublished row, unrelated section, owner credential or
      unrestricted asset is delivered. Test code changes, uninstall, upgrade, restore, load errors
      and forged or stale frame messages. Require a working fallback for each case.

### 8. Integrate Ryo and prepare launch

- [ ] Add source discovery and draft capabilities through the existing agent registry. Enable
      Ryo-assisted setup and private plugin authoring. Show a first-party review with disclosure
      changes. Test MCP, Ryo, API key and plugin callers against all owner-only operations.
- [ ] Update [user documentation](apps/docs/src/content/docs/concepts), plugin authoring and
      reference, agent guidance, self-hosting, configuration, backup and upgrade guides. Remove
      stale sharing and privacy statements. Update the owning READMEs as implementation lands.
- [ ] Update [shared product facts](packages/product-facts/src/pro.ts), [marketing and pricing](apps/website),
      screenshots and examples. Use fictional data in a cross-plugin profile and a direct share.
      Make reachability, Community limits, Pro lapse and loss of control over downloaded copies clear.
- [ ] Add release fragments per [the release guide](.changes/README.md). Before rollout rehearse
      a switch-off, revocation, restart and restore. Report failed refresh counts, queue age,
      capture duration and storage use without logging page contents, addresses or secrets.

### Validation for implementation

Run root Turbo checks with filters for affected workspaces before their tests. Include backend
`test:integration` for database and sandbox behavior. Use real layers, TestClock for controlled
time in unit tests and the repository's browser harness. Keep browser journeys small. The proposed
initial files are `e2e/src/api/kernel/shared-pages.test.ts` and `e2e/src/browser/shared-pages.test.ts`.
Extend affected plugin suites for domain behavior. Follow [the e2e guide](e2e/README.md).

After implementation and review fixes, run the repository cleanup skill. At final acceptance,
run `bun run check` before rerunning affected tests. For example, from the repository root for
the first browser milestone, extending the filters to every changed workspace, run

```sh
bun run check
bun turbo test --filter=@ryot-io/kernel-backend --filter=@ryot-io/kernel-client --filter=@ryot-io/contract
bun turbo test:integration --filter=@ryot-io/kernel-backend
bun turbo --filter=@ryot-io/e2e test:e2e -- 'src/api/kernel/shared-pages.test.ts' 'src/browser/shared-pages.test.ts'
```

Before opening a pull request run `bun ci/release/release-note.ts <base-branch>`. Record the
actual test files, results and outstanding risks with each handoff.
