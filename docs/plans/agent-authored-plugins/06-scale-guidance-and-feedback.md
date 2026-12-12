# Phase 6: Scale, Guidance and Feedback

Read [00-overview.md](00-overview.md) first.

## Goal

Agents build plugins that work over large data, follow the same guidance on Ryo and MCP, try what
they build before activating it, and can see what they built.

## Motivation

A user had an agent build an "Episode Progress" screen in Ryot. We replayed that conversation
against Ryo, the built-in agent, on Sonnet and found these gaps:

1. **Ryo cannot see what it builds.** The UI SDK defaults produced broken layouts:
   `SegmentedControl` text overlapped, a `Switch` had no visible label and `DisclosureTrigger` did
   not fill its width.
2. **Large data.** Queries are capped at 100 rows and read page by page in sequence. Private plugins
   have no server-side aggregation, and Ryo misused device storage as a cache.
3. **The kernel members read refuses 100 rows.** It enforces the agent byte budget as an error.
4. **Ryo's habits.** It activated without trying its queries, used a lint suppression and ignored a
   promise rejection.
5. **Agent guidance is split.** Ryo's prompt hard-codes guidance that MCP agents never get.

## Principles

- Breaking changes and large refactors are allowed; nothing keeps a compatibility path or a
  workaround.
- One way to do each thing: deduplicate what exists and never add a second way.
- Code stays DRY across the touched files and related features; shared code moves into packages.

Each sub-phase below lands as its own commit.

## Decisions

| #   | Decision                                                                                                                                                                                                                                | Rationale                                                                                                                           |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| D13 | One page rule, enforced in `RyotQLService.runDocument` after presentation enrichment for every caller. Pages stop before a byte budget; only a single row that does not fit fails, with `row-too-large`.                                | Budgets become a page boundary instead of an error, and one enforcement point sees the final rows, presentation included.           |
| D14 | One budget table per audience in `@ryot-io/ryotql/paging`. Multi-query documents fit unpageable queries first and split the rest evenly.                                                                                                | Every caller reads its budget from one place.                                                                                       |
| D15 | Agent `execute` sandbox reads use the sandbox budget, not the agent budget.                                                                                                                                                             | The model sees only the script's final, truncated output, so intermediate reads need not fit a tool result.                         |
| D16 | One row cap, `MAX_PAGE_ROWS = 1000`, for rows, grouped aggregates, the agent schema and the saved-view page size. Recipes declare only a default `limit`. Includes keep their limit of 100.                                             | Bytes bound a page; separate row caps forced large reads into many small sequential pages.                                          |
| D17 | Paged grouped aggregates need a resumable order; otherwise they are not paged.                                                                                                                                                          | Today a grouped aggregate can report more rows with no cursor to reach them.                                                        |
| D18 | One pagination module, `@ryot-io/ryotql/paging`, with one `PaginationError`. Clients treat `limit` as a maximum and rely only on `hasMore`.                                                                                             | Three copies of page reading exist today, each with its own errors.                                                                 |
| D19 | `kernel:collections.members` pages under the budget like every other read; there is no agent-only recipe.                                                                                                                               | The members read is not special; one recipe serves every audience.                                                                  |
| D20 | Computed declared queries: `defineQuery` is a new backend script kind whose output is query rows and has no change set, limited to `POLICY_SAFE_SANDBOX_CAPABILITIES` and never HTTP.                                                   | Private plugins get server-side aggregation through the declared-query path they already use, and the type makes writes impossible. |
| D21 | Computed queries page with an HMAC offset cursor carrying the result hash and execution clock. Each page recomputes, and a changed hash uses the existing `stale` behaviour.                                                            | Paging needs no stored results and reuses the staleness rule declared documents have.                                               |
| D22 | Operations are write-only. Read operations become computed queries and operations lose the `readOnly` hint, which capabilities derive from kind; anything that needs HTTP stays an operation.                                           | One way to read declared data.                                                                                                      |
| D23 | `client.publication.query` and `client.publication.describe` are removed; kernel renderers use `queryDeclared` against a kernel declared source.                                                                                        | Publications read through the same declared-query path as everything else.                                                          |
| D24 | Dropped: plugin RyotQL reads stay user-wide.                                                                                                                                                                                            | The user accepts cross-plugin reads as an install-time risk.                                                                        |
| D25 | Fold subjects and inputs, and hook targets, name their owner: `self`, `kernel` or a declared dependency. `plugin_id` joins the derived-value and derived-change primary keys.                                                           | Derived data over a dependency's data without moving that data, in one form that first-party plugins also use.                      |
| D26 | Folds over a dependency's data run only as background jobs, dependency cycles are rejected, and a fold whose input schema is removed goes dormant instead of refusing the dependency's update.                                          | The owner's in-app saves stay fast, and a dependency can always update.                                                             |
| D27 | Hooks target kernel or dependency schemas, including the kernel `member-of` relationship. The collection-event special case is removed.                                                                                                 | One hook mechanism replaces a kernel-only exception.                                                                                |
| D28 | One agent guidance module, generated from a canonical agent docs page, feeds Ryo's prompt and MCP `instructions`. Plugin `agentInstructions` reach both through the `search` namespace listing.                                         | Ryo and MCP agents get the same guidance through one path.                                                                          |
| D29 | The SDK reference served to agents keeps doc comments.                                                                                                                                                                                  | Doc comments carry usage guidance that type signatures cannot.                                                                      |
| D30 | `plugin_try` runs a draft's queries as well as its operations, with a flat input that requires exactly one.                                                                                                                             | Agents can try what they changed before activating it.                                                                              |
| D31 | Activating a plugin with changed operations or queries that were never tried returns an `untried` result once; the agent repeats the call with `acknowledgeUntried: true`. Draft reviews show it informationally, outside the approval. | It catches untested activations without blocking deliberate ones, and it is not authority.                                          |
| D32 | UI SDK defaults produce correct layouts: `SegmentedControl` options size themselves, `DisclosureTrigger` takes a required `variant`, and `SwitchRow` replaces `Switch`.                                                                 | The right layout must be the default, because an agent cannot see a broken one.                                                     |
| D33 | `useDeviceStorage` writes are fire-and-forget with rollback and an `error` field, and the store is documented as per-device preferences, not a data cache.                                                                              | Callers cannot ignore a rejection, and the docs stop suggesting a cache.                                                            |
| D34 | `@ryot-io/plugin-build` runs oxlint on plugin sources with the first-party rules and rejects suppression comments; findings are build diagnostics.                                                                                      | The CLI and the server share one build, and agent-written code meets the first-party bar.                                           |
| D35 | Preview captures are rendered by the plugin frame itself with a DOM-to-image library loaded as a lazy chunk, preferably `modern-screenshot` (MIT). html2canvas is rejected because it cannot draw oklch colours.                        | The frame already holds the rendered DOM, so capturing needs no browser on the server.                                              |
| D36 | The latest capture per workspace and layout (phone and full) is stored as `bytea`, cascades with the workspace and is not backed up.                                                                                                    | A capture is feedback for the current draft, not user data.                                                                         |
| D37 | Ryo receives only the newest capture as an image, and only when the model accepts images. MCP reads captures through a read-only `plugin_capture` tool whose image Ryo sees as the same message part.                                   | One path for both agents, and token use stays bounded.                                                                              |
| D38 | Image input is declared per assistant provider and by the `SERVER_ASSISTANT_IMAGE_INPUT` setting; the capture button is hidden when the model does not accept images.                                                                   | Not every configured model accepts images, so the administrator declares it.                                                        |

## P1: One page rule and one pagination helper

### Enforcement (D13)

`RyotQLService.runDocument` (`kernel/backend/src/modules/ryotql/service.ts`) encodes each final row,
presentation included, sums the bytes and stops before the budget is exceeded. The cursor comes from
the last row kept: the executor exposes `cursorAt(index)` instead of a single cursor. The SQL
cumulative cut in `ryotql/executor.ts` stays only as a coarse pre-filter with the same budget.

Two RyotQL bad-request reasons replace `result-too-large` and `snapshot-too-large`:

- `row-too-large`: a single row does not fit, or a query that cannot page does not fit.
- `too-many-groups`: a grouped aggregate that cannot page returns more than 1,000 groups.

### Budgets (D14, D15)

One table, `PAGE_BUDGET_BYTES` in `@ryot-io/ryotql/paging`:

| Audience    | Budget                                               |
| ----------- | ---------------------------------------------------- |
| agent       | About 60 KiB (64 KiB minus the tool-result envelope) |
| sandbox     | 1 MiB                                                |
| screen      | 1 MiB                                                |
| publication | 2 MiB, the snapshot limit                            |
| internal    | None                                                 |

When a document has several queries, the queries that cannot be paged are fitted first and the rest
of the budget is split evenly across the pageable ones.

The agent budget has no user until P4: every capability, agent `execute` sandbox reads included,
uses the sandbox budget.

### Row cap (D16, D17)

One `MAX_PAGE_ROWS = 1000` applies to rows, grouped aggregates, the agent schema and the saved-view
page size.

- `MAX_ROOT_PAGE_SIZE` is gone.
- Recipe `maxLimit` is gone; recipes declare only a default `limit`.
- The saved-view cap of 100 is gone.
- Includes keep their limit of 100, and their bytes count toward the parent row.
- `aggregate()` has no default limit. A grouped aggregate may declare a `limit` only when a cursor
  can resume it (`groupedAggregateResumable`): every group is a scalar value, or is read through a
  join made only for the page's groups. The validator rejects a limit on any other grouped
  aggregate, which returns every group at once.

### One pagination module (D18)

`@ryot-io/ryotql/paging` provides `readAllPages(load, { maxItems? })`, `nextPageCursor` and a single
`PaginationError`. Plugins reach them, with `MAX_PAGE_ROWS`, through `@ryot-io/plugin-kit/ryotql`;
the kernel client imports the module directly. It replaced the backend SDK's, the client SDK's and the
kernel client's own helpers and their error classes.

`useRyotInfiniteQuery` and `paginationItems` stay in the client SDK and import from it. Clients treat
`limit` as a maximum and rely only on `hasMore`; "load more" lists page by cursor rather than growing
`limit`.

### Members read (D19)

`kernel:collections.members` no longer fails at 100 rows; it pages under the budget. The recipe keeps
its property projection, which the read needs. There is no separate agent-only recipe.

## P2: Computed declared queries

### Declaration (D20)

`defineQuery` in the backend SDK is a new script kind. `ryot plugin build` derives its manifest
entry:

```ts
queries[name] = {
  kind: "script",
  scriptSlug,
  title,
  description,
  parameters: AppSchema,
  result: { [query]: rowJsonSchema },
};
```

Document entries become `{ kind: "document", ... }`.

### Execution

- `sources.resolve` (`kernel/backend/src/modules/ryotql/sources.ts`) returns either a document or a
  script.
- The engine is split. `RyotQLEngine` (`ryotql/engine.ts`) executes documents only.
  `RyotQLService` (`ryotql/service.ts`) is the entry point for every read: it sends documents to the
  engine and scripts to the `ComputedQueries` port (`ryotql/computed.ts`). Boot provides that port
  from `plugins/queries/computed.ts`, which avoids a RyotQL and scripts dependency cycle.
- A reader's script runs on the interactive lane under the reader's pinned principal. A draft's
  script runs as its owner's dry run, pinned to the draft revision.
- The script returns `{ [query]: items[] }` and no `changes`, so its type cannot write. Output that
  does not match the declared rows fails with `computed-output-invalid`.
- Its capabilities are limited to `POLICY_SAFE_SANDBOX_CAPABILITIES`
  (`packages/contract/src/modules/scripts/wire.ts`). It never gets HTTP.

### Paging (D21)

The kernel pages the script's output with an HMAC offset cursor carrying the result hash and the
execution clock. Each page recomputes; if the hash differs, the existing `stale` behaviour applies.

### Authority, shared screens and drafts

- A computed query has the same authority scope as a declared document.
- A shared screen visitor's script (`RyotQLService.executeForVisitor`) runs as a
  `publication-visitor` subject on the background lane. It is limited to the composed plugin set and
  gets the owner's settings and preferences without secret values, no integrations and no writes.
  The ten second publication limit covers the whole run.
- The script's `executeRyotql` goes through `RyotQLEngine.readForVisitor`, at the run's clock under
  the publication statement timeout. It reads only inline documents and the published plugins'
  declared documents, and refuses any document that binds an entity-source parameter, so the
  owner's saved views and collections stay unreachable. Kernel publications still read their
  saved-view and collection sources through `executeDeclared`.
- A snapshot runs each script once, at capture (`RyotQLService.captureDeclared`), at the document's
  clock and within the publication page budget.
- Drafts and dry runs go through the `plugin-draft` source. `plugin_try` accepts `{ operation }` or
  `{ query }`; the query part lands in P4.

### Client

`queryDeclared` accepts one contract, `{ parameters, decode }`, which recipes and `defineQuery` both
produce.

### Operations become write-only (D22, D23)

- Operation hints are `{ idempotent, destructive }`. `readOnly` is no longer an operation hint.
  Capabilities keep it, derived from kind: queries read and operations write. Agent tools, MCP
  `readOnlyHint`, auto-approval, demo gating and kernel capabilities read it from there, so every
  user operation needs write confirmation. Plugin review lists every added operation and every
  `auth` change.
- The read operations moved:
  - Media `media-monitoring-status` is a computed query (`plugins/media/backend/queries/`) whose
    contract lives in `shared/media-monitoring-operations.ts`.
  - Media `resolve-episodes` is a computed query for one reference, given as scalar parameters. It
    returns at most one `{ entityId }` row, under the single unambiguous candidate rule. The batched
    lookup stays only as the import workflow step `import.resolve-episodes`, and both share one
    resolver (`backend/lib/episode-resolution.ts`).
  - The fixture plugin's `greet` is a computed query.
  - Fitness `workout-editor-context` is deleted. The editor reads its defaulted settings through
    `client.userSettings`, decoded with `WorkoutPreferenceSettingsSchema`, and Pro from the account.
- Anything that needs HTTP, such as `metadata-lookup`, stays an operation.
- `client.publication.query` and `client.publication.describe` are removed from the client SDK.
  Kernel renderers (`packages/kernel-renderers/src/publication.tsx`, `publication-item.tsx`) move to
  `queryDeclared` against a kernel declared source.

## P3: Derived data over dependencies' data

### Rulings

- Folds are a top-level manifest section, `folds[]`, not a property of entity schemas.
- A plugin's dependencies are the transitive closure of its declared dependencies, resolved against
  the user's ready plugins, everywhere they are used. `pluginDependencyClosure` and
  `findDependencyCycle` live in `packages/contract/src/modules/plugins/dependencies.ts`.
- Editing a membership's notes marks the member for refolding; it adds no event.
- Fold signatures are stored per user and plugin, with the foreign schemas they resolve.

### Read authority (D24, dropped)

Plugin RyotQL reads stay user-wide: the user accepts cross-plugin reads as an install-time risk.

### Folds over foreign subjects (D25, D26)

- **Manifest.** Each `folds[]` entry has:
  - a `subject` of `{ owner, entitySchemaSlug }`;
  - owner-qualified `events` and `entityProperties`;
  - `rollups`.

  An owner is `self`, `kernel` or a declared dependency. Media and Fitness use `self`. The entity
  schema `fold` column, `PluginEntityFold` and `plugin-folds.ts` are gone.

- **Keys.** `plugin_id` joins the primary keys of `derived_value` and `derived_change`.
  `derived_rollup` is keyed by user, plugin, rollup, subject and row key, so a fold keeps rollup rows
  per subject.
- **Runs.**
  - A fold of the plugin's own subject still runs right after an in-app save.
  - A dependent fold, over a kernel or dependency subject, runs only as a background job, queued with
    no grace delay.
  - A dependent fold writes only its subject's value, refresh and rollup rows. Event and link
    projections stay with the owner.
- **Relationship writes.** Relationship updates and deletes mark their source subject, as inserts
  do. Editing a membership's notes therefore refolds every fold of the member, and hooks see it as a
  `member-of` `update`.
- **Cycles.** Activation and system-set validation reject dependency cycles, using the same
  `findDependencyCycle` as page preparation.
- **Signatures.** `derived_fold_signature(user_id, plugin_id, signature)` records each user's fold
  signature per plugin. A signature covers each fold the plugin can run for the user:
  - its declaration and script hash;
  - the definitions of the event schemas it folds and of the entity properties it reads, resolved
    among the user's plugins whatever their owner;
  - the plugin's projected relationship schemas.
- **Replays.** The revision replay check covers a user's plugin and the user's plugins whose folds
  name its package. Each whose signature changed rebuilds, and the new signature is recorded.
  - A dependency's activation therefore replays a dependent only when it changed a schema the
    dependent reads.
  - Rebuilds, including restore's, record the signatures they run under.
- **Dormancy.** A fold whose dependency is missing, or lacks a schema or property the fold names, is
  dormant for that user: it is not routed, and its rebuild deletes its outputs.
  - When a dependency removes a schema, the dependent shows `needsUpdate`, and the update is never
    refused.
  - When the user hides or uninstalls a dependency, only that user's folds go dormant, without
    `needsUpdate`. They replay when the dependency is back. Hiding, showing and uninstalling run the
    check in their transaction.
- **Deleted.** `derived_value.plugin_revision_id` and the signature recomputed from revision IDs.

### Hooks (D27)

- Hook targets name their owner: `self`, `kernel` or a declared dependency.
- Targets on kernel or dependency schemas are user after-hooks. The planner resolves dependency
  owners per user, and a target whose dependency is missing matches nothing.
- The kernel `member-of` relationship is a target.
- A hook target on a schema its dependency no longer declares counts toward `needsUpdate`.
- Removed:
  - `KernelCollectionEventHookTarget` and its literal list;
  - the kernel observer check in the automation planner;
  - the `collection-event` reaction kind and its messages;
  - `kernelCollectionEventTarget` and the exception section of the lifecycle hooks docs.

### Activation review and backups

- The `fold-input` change names its owner, for example "Keeps derived data about your Media games…".
  Reactions on foreign schemas are shown too.
- Backups keep `fold-values.ndjson` per plugin, and the export cursor pages by entity and plugin.
- Restore rebuilds the restored plugins' folds and records their signatures. The signatures are not
  backed up.

## P4: One agent guidance module and Ryo's habits

### Guidance module (D28)

- The shared guidance is the docs page `apps/docs/src/content/docs/agents/index.md`; `agents/execute.md`
  is the `execute` topic. `kernel/backend/tooling/agent-docs.ts` (formerly `plugin-docs.ts`) writes
  `agent-guidance.generated.ts` and `agent-docs.generated.ts` during `build`; both are gitignored and
  Turbo builds them before `check` and tests. CI runs the kernel-backend tests when those docs change.
- The `AgentGuidance` service (`agent-tools/guidance.ts`) serves the text. Ryo's prompt is a role line,
  the shared guidance, a Ryo-only "Working in the chat" section and replies. MCP sends the same text as
  `instructions`.
- Tool descriptions state behaviour only, and generic `instruction` strings are gone; instructions that
  carry data stay. Screen presentation guidance lives in the `plugins/screens` topic.
- A plugin's top-level manifest `agentInstructions` (stored on `plugin_revision`) reaches Ryo and MCP
  through `search`: the listing with no query or namespace names every namespace with capabilities
  and every ready plugin with instructions, and a `namespace` search returns that plugin's
  instructions. Ryo's installed-plugins section is gone.

### SDK reference (D29)

`plugin-client-compiler/src/sdk-reference.ts` writes each export's and SDK member's doc comment, read
with `getDocumentationCommentOfSymbol`. JSDoc tags are left out.

### `plugin_try` runs queries (D30)

`PluginTryInput` is one flat object with `operation`/`input` or `query`/`arguments`/`pages`; a filter
requires exactly one target, so its JSON schema has no top-level `anyOf`. A query runs through the
`plugin-draft` source with the inner kind `plugin` under the agent page budget; a failing computed
query returns its script's logs to the draft's owner.

### Tried state (D31)

- `plugin_workspace_trial` keeps the signatures completed dry runs tried, keyed by plugin, kind, name
  and signature. A signature hashes the manifest entry and its script's `contentHash`. Signatures that
  neither the build nor the active revision declares are pruned, so reverting an entry makes it
  untried again, and a Ryot upgrade that rebuilds scripts resets trials.
- Untried means a user operation or declared query the build adds or changes over the active revision
  whose current signature no completed dry run tried. Integration operations can't be dry-run and
  never count.

### Activation (D31)

- `validateForAccount` gates activation once for Ryo and MCP: it answers
  `{ status: "untried", untried, instruction }` and records the draft revision it answered for.
  `acknowledgeUntried: true` is honoured only for that revision.
- Reviews carry an informational `untried` count, never names, in the chat, the MCP confirmation and
  pending activations in Settings › Plugins. It is not part of `PluginActivationApproval`.
- Ryo's transcript labels an activation call that did not activate "Checked a plugin before
  activating". A call that now needs an approval it was not asked for returns `changed` and asks the
  model to call again.

## P5: UI SDK defaults, device storage and build lint

### UI SDK defaults (D32)

- **`SegmentedControl`.** Options are `whitespace-nowrap`, `flex-1` when `fill` and `shrink-0`
  otherwise. The replaceable default is `min-w-8 px-3 pointer-coarse:min-w-10`, so
  `optionClassName` remains only for real overrides (`w-12` for the energy unit, `px-2` in tight
  `fill` rows).
- **`DisclosureTrigger`** takes a required `variant: "row" | "inline"`.
- **`SwitchRow`** replaces `Switch`:
  `SwitchRow({ title, description?, leading?, checked, onChange, disabled? })`. It shares a private
  `RowLayout` with `Row`, rendered as a `<label>`; the switch is labelled by the title and described
  by the description. Every toggle uses it, including the former hand-built rows. Drag handles,
  delete and clear buttons sit beside the row, never inside the label. Customize rows are 56px.
- **`SearchField`** sets its own height from a `density` that shares `TextField`'s heights.
- **`MetricGrid`**'s `comparisonLabel` is optional; without it the badge shows only the signed
  change.

### Device storage (D33)

`useDeviceStorage`'s `set` and `remove` return nothing: the value updates at once and persists in
the background. A refused write restores the last stored value and sets `error`; only the latest
write's failure counts, and a new write clears `error`. A value the schema cannot encode is not
written and reports `invalid-input`. The docs say it holds per-device preferences, not a data
cache. A stored media episode order the show no longer offers reads as no selection.

### HTTP in plugin clients

`@ryot-io/plugin-client-sdk/plugin` exports `HttpClient`, `HttpClientResponse` and
`HttpClientError`, and the plugin runtime provides a fetch-backed `HttpClient`, so scheduled work
can request the client's own files (the frame's policy allows only those). Fitness loads its
workout sounds this way. Backend scripts never see it.

### Build lint (D34)

`@ryot-io/plugin-build` lints non-test sources in `backend/`, `client/`, `manifest/` and `shared/`
after both compilers succeed:

- **Suppressions.** Any comment line carrying `eslint-disable`, `oxlint-disable`, `@ts-ignore`,
  `@ts-expect-error` or `@ts-nocheck` fails the build with a `lint` diagnostic.
- **Rules.** `packages/plugin-build/plugin-lint.json` holds the plugin rules (hooks, floating and
  misused promises, exhaustive switches, correctness); the root `.oxlintrc.json` extends it. Plugin
  builds also reject `void` expressions.
- **Type environment.** Sources are staged with the client compiler's options, ambient
  declarations, allowed packages and dependency staging, all shared from one place, and linted
  with type-aware oxlint.
- **Limits.** The `PluginSourceLinter` port runs at most two lints at a time, with a sanitized
  environment, bounded threads and Go memory, and the client compiler's timeout. A timeout is a
  `lint-timeout` diagnostic; a linter that cannot run is `PluginBuildUnavailable`.
- **Distribution.** `oxlint` and `oxlint-tsgolint` are plugin-build dependencies, installed into the
  server image with it; the image's compiler smoke run requires the lint to catch a finding.

## P6: Preview captures for Ryo and MCP

### Capture (D35)

- Pro users capture a draft's preview from Ryo's draft dialog or the full-screen preview. Settings
  links to the full-screen preview.
- The parent asks the frame over the bridge. The frame renders its visible viewport with
  html-to-image, loaded as a lazy chunk; stylesheets load with `crossorigin` so fonts are embedded,
  and images its policy cannot fetch draw as a gray placeholder.
- The parent accepts only a bounded PNG, fits the long edge to `PLUGIN_CAPTURE_MAX_EDGE`, re-encodes
  it as a JPEG within `PLUGIN_CAPTURE_MAX_BYTES` and saves it at once. The canvas code is one
  helper in `@ryot-io/plugin-ui-sdk/canvas`, shared with report export.
- A reused frame hands its capture to the new screen, and the capture sheet closes with its frame.

### Storage (D36)

`plugin_workspace_capture` keeps one row per workspace and layout. A recapture replaces the row
under a new id. The row stores the build's `revisionId` and `draftRevision`, the size read from the
JPEG header and the bytes; rows cascade with the workspace and are not backed up.
`PUT /plugins/workspaces/:pluginId/captures/:layout` refuses a capture of a stale build, and
`GET /plugins/workspaces/captures/:captureId` returns the JPEG. Both are first-party and Pro only,
and every capture read goes through one Pro-checked service method.

### Ryo (D37)

- Send to Ryo sends a `preview-capture { pluginId, captureId, draftRevision, layout }` part with an
  optional note, into the dialog's conversation or, from the full-screen preview, a new one.
- Every capture is captioned; only the newest in the history is sent as an image, and only when the
  provider accepts images. Images follow a round's tool results as a user message, because tool
  messages cannot carry them.
- Token estimates count 1,600 tokens per image outside the characters-to-tokens ratio, and subtract
  it from measured input tokens. Compaction uses the captions.
- A retried send replays before the capture is checked. Restore drops capture parts. A missing
  capture reads "This capture is no longer available."

### MCP (D37)

- `plugin_capture { pluginId, layout? }` returns the latest capture's layout, draft revisions, time,
  size and `stale`, with the image. Without one, it tells the agent to ask the person to capture.
- `AgentToolOutcome` carries an optional message part and image. MCP emits a text and an image
  block; Ryo persists the part and reuses the newest-capture path.

### Image input (D38)

`assistant_provider.image_input`, `SERVER_ASSISTANT_IMAGE_INPUT` and the backup provider record
carry it. Without it, Send to Ryo is hidden and Ryo has no `plugin_capture`; Capture stays for MCP.

### Phone and full layouts

Ryo's draft dialog has a Phone/Full toggle on desktop that narrows the preview and reloads it. The
full-screen preview records its current layout.

## Deleted

- `agentPageLimit`, `cappedRequest` and `boundedQuery` (`agent-tools/kernel-capabilities.ts`), the
  `query-result-too-large` message, and the `result-too-large` and `snapshot-too-large` errors.
- `MAX_ROOT_PAGE_SIZE`, recipe `maxLimit` and the saved-view cap of 100.
- `packages/plugin-backend-sdk/src/core/pages.ts`, `packages/plugin-client-sdk/src/queries/cursor-pages.ts`,
  `kernel/client/src/api/load-all-pages.ts` and their error classes.
- The read operations `media-monitoring-status`, `resolve-episodes`, `greet` and
  `workout-editor-context`, the operation `readOnly` hint, and `client.publication.query` and
  `client.publication.describe`.
- `KernelCollectionEventHookTarget` and its literal list, the kernel observer check in the automation
  planner, the `collection-event` reaction kind and the matching section of the lifecycle hooks docs.
- `packages/definitions/src/plugin-folds.ts`, `PluginEntityFold`, the `definition_entity_schema.fold`
  column, `derived_value.plugin_revision_id` with the fold signature recomputed from revision IDs, and
  page preparation's own cycle check.
- Ryo's Tools, Approvals and Plugins prompt sections, and its installed-plugins section.
- `executeTopic` (`agent-tools/docs.ts`).
- `packages/plugin-ui-sdk/assistant-reference.md`, moved into the docs site.
- Workflow advice in tool descriptions (`packages/contract/src/schema/agent-tool.ts`).
- Generic `instruction` strings in `agent-tools/service.ts`, `agent-tools/docs.ts`, discovery and
  `assistant/turn-runtime.ts`. Instructions that carry data stay.
- `client.assistantInstructions`, replaced by top-level `agentInstructions`.
- The `Switch` export, the 4 hand-built switch rows and the redundant `optionClassName="px-3"`
  overrides.
- Lint suppressions and `void`-discarded promises in first-party plugins.

## Acceptance

After P6, the episode progress replay is re-run against Ryo on Sonnet, with real APIs and no
workarounds, as before. Ryo builds the screen without the gaps listed in the motivation.

### Acceptance follow-ups

The replay after P6 built a correct episode board end to end. It also found four gaps, now fixed:

- **Transcripts page by message.** Each user or assistant message is one row. Tool-call results
  project only the fields the UI shows, so a conversation of any length opens. A recipe reads one
  call's full result.
- **Usage per provider request.** `assistant_usage` records input, output, cache read and write, and
  reasoning tokens for every round and every compaction. The context measurement comes from the
  newest round. The assistant eval reports usage; the data is not backed up.
- **Native Anthropic API.** `SERVER_ASSISTANT_API` (`openai-compatible` or `anthropic`) and the
  provider's `api` select it. It uses adaptive thinking and cache breakpoints on the system message,
  the previous turn and the last message.
  - Rounds keep thinking, text and tool calls in model order.
  - Reasoning is replayed only while its system prompt, tools, model and captures are unchanged.
  - Compaction asks for its summary in the round's own request.
- **`plugin_try` timings.** Results carry `timing: { pageMs, totalMs }`, measured on the host
  clock.
