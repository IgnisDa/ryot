# Progress

Baseline: `ultra-rewrite` at `e3832d086f`. `bun run check` passed (52/52 tasks, no type errors).

## Batch 1: Delete unreferenced code

Identifier-index scan of every tracked source, manifest, and document for exports with no reference
outside their definition.

- Deleted two dead files: `kernel/backend/src/platform/workflow/deadline.ts` and
  `packages/plugin-backend-compiler/src/runtime-build/process.ts`.
- Deleted dead functions: `pinnedRevisionScript`, `workflowInterruptRequested` (and its deferred),
  `asIndependentWorkflowRoot`, `makeMemoizingWorkflowEngine`, `useLatestListState`,
  `decodeStoredAppSchema`, `compileOptionalFilter` (and `FilterInput`), `nullableEquals`,
  `sourceApiHost`, `mediaArchiveDirectory`.
- Deleted 40 unused schemas, recipe result aliases, and test fixtures across contract, RyotQL
  recipes, and the Fitness, Fixture, and Media plugins.
- Left unused Plugin Backend SDK exports in place pending confirmation (task T12).
- Net: 40 files, +4/−277.
- Verified: `turbo check` for the 10 affected packages; `turbo test` for ryotql, ryotql-recipes,
  plugin-client-contract, and fixture-plugin. Remaining affected suites run in the final verification.

## Batch 2: Duplicate function bodies down to 120 characters

Lowered `MIN_BODY_LENGTH` in `ci/duplicate-functions.ts` from 200 to 120 and removed every
duplicate cluster it found, with three reasoned allowlist entries.

- `@ryot-app/ts-utils` gains `order.ts` (`compareCodeUnits`), `bytes.ts` (`bytesEqual`,
  `concatBytes`), `metrics.ts` (`observeMetric`), and `canonicalFileRecordHash`. They replace
  hand-written copies in the backend, sandbox, i18n, plugin archive, Vite compiler, client
  navigation, and Plugin Backend SDK.
- `isJsonObject`/`JsonObject` now live beside `JsonValue` in the contract and reach plugins through
  `@ryot-app/plugin-kit/schema`. They replace the backend, RyotQL recipe, and Media copies.
- Backups: `spooledArchiveSections` is the one mapping from spooled sections to archive input,
  used by the export job and the streaming-memory workload.
- Compilers: `asSandboxCompilationFailure` and `clientPluginEntryFailure` replace five inline copies.
- RyotQL recipes: `decodeJsonRowsPage`/`jsonRowsPage` replace the calendar and signal-schedule
  page decoders.
- Client: `ClientPageNotice` replaces the entity and plugin route notice components.
- Media TVDB providers: dropped four identity `.map` copies of role-accumulator entities.
- Allowlisted: plugin index/splat file routes, the shared name-field render prop, and Media's
  `joinBytes` (plugins cannot import ts-utils; tracked as T19).
- Review: one independent read-only pass found no behavior changes or boundary violations. Applied:
  `isJsonObject` takes `JsonValue | undefined` (callers holding `unknown` use `isObjectRecord`), the UI
  SDK's private copy now imports it, and three more comparators use `compareCodeUnits`. Rejected: merging
  the automation planner's `compareText` into `compareNullableText`, which orders nulls the other way.
- Verified: `turbo check` for the 14 affected packages (41/41) and again after the review fixes (31/31).
  Tests: ts-utils, i18n, plugin-archive, ryotql-recipes, vite-compiler, Media, and both compilers pass.
  The kernel-backend suite (pulled in by `^test`) passed 3,011 of 3,022; all 11 failures were
  392–842 s timeouts under a load average of 40. The 8 affected files re-ran clean (163/163, 57 s).

## Batch 3: Every exported value has a consumer

Added `ci/unused-exports.ts` to `check:tooling` (ADR-003). It indexes identifiers across every
tracked code, manifest, and MDX file and fails when an exported `const`, `let`, `function`, or
`enum` has no reference outside its module.

- Dropped `export` from 533 declarations used only in their own module, across 20 workspaces.
  Deleted `collectionMembersCountsRecipe`, which batch 1 left unreferenced.
- Kept five exports that other packages' declaration emit needs (`AuthoredDialect` and four tagged
  errors). That is why the gate checks only values.
- Net: 272 files changed, 1374 insertions(+), 1454 deletions(-).
- Verified: `turbo check` on 21 workspaces (41/41) and both CI gates pass. Tests for ryotql,
  ryotql-recipes, contract, i18n, config, and definitions pass (15/15). The type check covers test
  files, and dropping `export` cannot change runtime behaviour.

## Batch 4: Complete ownership map

- The root `AGENTS.md` ownership map omitted 11 workspaces: website, browser extension, Kodi add-on,
  e2e, ci, config, instance contract, email templates, languages, ts-utils, testing, and assets.
  Each now has a one-line responsibility.
- `ci/workspace-coverage.ts` now also fails when a workspace package is missing from the map. A
  deliberate removal confirmed that it fails.

## Batch 5: One listener-set primitive

- Added `createListeners` (`subscribe`, `notify`, `clear`) to `@ryot-app/ts-utils/listeners`, with a
  behaviour test. It replaces 17 hand-rolled `useSyncExternalStore`-style listener sets in the kernel
  client (authorization, background submissions, device, i18n, theme) and both client SDKs (bootstrap,
  bridge session, client, navigation, entity results, pagination, submission, locale store, settle
  tracker, testing harness, report, shortcut).
- Left alone: the pagination one-shot `waiters` set, which is drained rather than notified, and the
  Fitness workout-editor controller, which as plugin code cannot import ts-utils.
- Net: 18 files, +86/−191.
- Verified: `turbo check` and `turbo test` for ts-utils, kernel-client, plugin-client-sdk, and
  plugin-ui-sdk. One kernel-client case ("Hosted OAuth consent > keeps the decision available after a
  submission error") hit a 564 s timeout in the full run and passed 3/3 alone (T25).

## Batch 6: Small single-source fixes

- Retry (T6): the entity-watch reconnect and the assistant provider retry now use
  `exponentialBackoffMs` instead of inline `2 ** attempt` math. Delays are unchanged.
- Media JSON (T11): MusicBrainz cover art uses the Effect `decodeJsonResponse`; the throwing
  `parseJsonResponse` is deleted.
- Media title case (T13): `title-case-delimiters.ts` merged into `title-case.ts` as
  `toTitleCaseFromDelimited`, so no two functions share the name `toTitleCase`.
- Contract (T15): `modules/scripts/wire.ts` no longer redeclares `SandboxFailureKind`.
- UTF-8 byte length (T14): `utf8ByteLength` in `@ryot-app/ts-utils/bytes` replaces both
  compilers' copies and about 14 inline `TextEncoder` counts in the backend, client, sandbox, i18n,
  plugin archive, and Plugin Backend SDK. The trusted sandbox runner inlines `@ryot-app/ts-utils/bytes`
  through the same alias mechanism as `@ryot-app/ts-utils/json`.
- T16 (`PluginMessageCatalogs`): the backend service and the contract schema share a name but
  are different concepts in different layers, so no change.
- Net: 38 files changed, 69 insertions(+), 74 deletions(-).
- Verified: `turbo check` and `turbo test` for ts-utils, both compilers, the Plugin Backend SDK,
  plugin archive, i18n, contract, sandbox, and Media (49/49). Type checks also pass for the backend,
  client, CLI, and e2e.

## Batch 7: Delete unused Plugin Backend SDK exports (T12, approved)

- Deleted `AutomationPolicyBatchResult`, `automationPolicyContextSchema`,
  `genericImportArtifactSchema`, `genericImportCapturesReference`,
  `genericImportMaterializeReference`, and `SandboxHostFailure`, plus the four import schemas only
  those references used. Net: 3 files, −40.
- Verified: Plugin Backend SDK `turbo check` and `turbo test`. Type checks pass for the backend,
  sandbox, Fitness, Fixture, Media, CLI, backend compiler, and e2e.

## Batch 8: Deterministic ordering without the host locale

`localeCompare` was the default "stable" sort, so lock ordering, backup archive entry order,
fingerprints, and `canonicalFileSetHash` all depended on the ICU locale (T20).

- An AST rewrite turned 106 machine-key calls (ids, keys, paths, slugs, ISO timestamps, hashes)
  into `compareCodeUnits` across 71 files, including 25 test expectations. Plugins and kernel
  renderers reach it through `@ryot-app/plugin-kit/schema`. The Fitness and Media local
  `compareText` copies are deleted.
- The 22 display-name sorts (names, labels, titles) are unchanged pending a collation decision (T26).
- Backup archives stay readable: the reader validates section order against
  `ARCHIVE_SECTION_PATHS`, not a comparator.
- New lint rule `ryot/no-locale-compare`, with rule tests, applies to the backend, sandbox, server,
  and every non-UI package.
- The CLI gains its `@ryot-app/ts-utils` dependency. The lockfile change is that one line. A plain
  `bun install` here rewrote every resolved URL to a private registry, so it was not committed.
- Net: 82 files changed, 254 insertions(+), 137 deletions(-).
- Verified: `turbo check` and `turbo test` for all 14 affected workspaces (54/54, including the
  full kernel-backend suite) and `bun run check:tooling`.

## Batch 9: One Media genre collector

- `collectGenreNames(label, values, nameOf)` in `plugins/media/backend/lib/media-genres.ts`
  returns null when genres are absent, fails when they are not an array, and trims and deduplicates
  one name per item. It replaces eight provider collectors: AniList, MyAnimeList, TMDB, TVDB,
  Hardcover, MangaUpdates, iTunes, and Listen Notes.
- TMDB's synchronous builders now take genres from the Effect pipeline, and AniList drops its
  `Effect.try` wrapper. TMDB and TVDB now also deduplicate names.
- Audible (nested category ladders with their own validation) and Google Books (two sources, split
  categories) keep bespoke collectors because their structure differs.
- Net: 13 files changed, 78 insertions(+), 183 deletions(-).
- Verified: Media `turbo check` and `turbo test` (41/41).

## Batch 10: One Media remote-image builder

- `remoteImages(...[url, purpose])` in `plugins/media/backend/lib/remote-images.ts` keeps the
  candidates that hold a URL, first occurrence of each URL. It replaces 18 inline
  `x ? [{ url: x, type: "remote", purpose }] : []` literals and the deduplicating collectors in
  AniList, MyAnimeList, and TVDB.
- Left as is: Google Books, Hardcover, iTunes, Spotify, YouTube Music, IGDB, and VNDB, which add
  provider fields (sizes, source IDs) or map collected URLs.
- Net: 21 files changed, 57 insertions(+), 109 deletions(-).
- Verified: Media `turbo check` and `turbo test` (41/41).

## Batch 11: Duplicate-function gate at 100 characters

`ci/duplicate-functions.ts` now flags identical bodies of 100 characters or more (was 120). The 13
new clusters are resolved by moving each body to one owner:

- `encodeUnknownJson` and `encodeJsonOrDie` in `@ryot-app/ts-utils/json` replace nine local
  `Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))` encoders in the backend, sandbox,
  backend compiler, and tooling.
- `isUploadContentType` in the contract's upload policy replaces two backend copies.
- `resolveSelfOwner` and `resolveSelfReference` in the contract's plugin references replace the
  definitions package's inline self-owner resolution.
- `FoldMarks.publishUpdated` owns the derived-values mark publication.
- `usePagination` returns `loadMore`, which retries a failed append and otherwise fetches the next
  page; four kernel settings screens use it.
- `signalNotification(signals)` in the Plugin Backend SDK returns the notification `run` and the
  trigger `targets`, both from one signals map; `notifySignals` is now internal. The trigger's
  `inputProjection` stays a literal because the backend compiler reads it statically. The kernel,
  Fitness, and Media notification automations use it.
- `importSummaryUnitCount(summary, unit)` in the SDK imports module replaces two Fitness sums.
- Fitness: `usePageNow` (three screens) and `setExplicitRest` (two editor actions).
- Media: `watchEntityItems` (five queries), `activityCollectionIds` (two activity tabs), and
  `syncedMediaPresentationSelection` (four recipe modules).
- Verified: notification trigger targets and projections are identical as sets before and after;
  `turbo check` for the 12 affected workspaces; `bun ci/duplicate-functions.ts` and
  `bun ci/unused-exports.ts`.

## Final pass: cleanup and repository-wide verification

- The kernel catalogs drop `recipe.parameter.collections`, orphaned when batch 4 deleted its recipe.
- The `ci` workspace's own lint now passes: `unused-exports.ts` reads files without an async
  callback, resolves paths with `URL` instead of `node:path`, and imports the plugin-facing package
  manifests as typed JSON instead of casting `JSON.parse`. Its exemption set is unchanged (381
  files). `workspace-coverage.ts` no longer spreads inside `flatMap`.
- `isUploadContentType` drops its cast, and five comments that restated plugin helpers are removed.
- Verified: `bun run check` (52/52 tasks, 10,074 files type-checked); `turbo test` for the
  contract, kernel messages, Fitness, and Media.

## Batch 12: Order display text at the render edge

- `Formatters.compareText` in `packages/i18n` orders text people read in the viewer's locale
  (numeric, ties by code units). Client models and screens take it from `useFormatters()`:
  kernel catalog groups, plugin preferences, the calendar renderer, Fitness muscle tiles, muscle
  and equipment counts, measurement A–Z, exercise notes, Media watch providers and platforms.
- Data orders use stable keys instead of names: the free-exercise-db cache and search tiebreak
  (external ID), the workout-exercise policy's links (entity ID, so stored `equipment` and
  `targets` keep a canonical order), and IGDB releases.
- Recipes stop sorting display names: the Fitness muscle-activity recipe returns rows, and
  `buildMuscleTiles` orders by the days it displays, which also makes invalid dates sort as never
  trained instead of breaking the comparator.
- Resolving a dynamic choice source yields static choices with `order: "label"`; schema-form lists
  those, and region choices, by rendered label. IGDB search options no longer sort in the sandbox.
- `systemRegion()` joins `systemTimeZone()` in `packages/i18n` (re-exported by the plugin client
  SDK) and replaces Media's `Intl.Collator` locale probe.
- Lint: `localeCompare` and `Intl.Collator` join the existing `Intl` restrictions, so only
  `packages/i18n` uses them; the custom `ryot/no-locale-compare` rule is deleted.
- Verified: a probe in the real sandbox showed V8 has ICU data there (an undetermined locale falls
  back to the host default, which is why ordering moved to the edge rather than a pinned locale);
  `turbo check` for the 13 affected workspaces; `turbo test` for i18n, contract, plugin UI and
  client SDKs, kernel renderers, kernel client, kernel backend, Fitness, and Media.

## Batch 13: One SDK owner for reading import sources

- New SDK entry `@ryot-app/plugin-backend-sdk/import-source`:
  - `importSourceBytes` reads an upload, ZIP entry, or gzip stream in windows (lifted from Media's
    `readMediaSourceRange`);
  - `csvFraming`, `jsonArrayFrames` (lifted from Media), and `xmlElementFraming(tag, root)` (lifted
    from Media's MyAnimeList framer) find complete records;
  - `importByteReader` owns the carried bytes, offset, end of source, and the record limit;
  - `collectImportPage` reads until records are framed, folds frames through the plugin's
    `take(frame, state)` within the page budget, supports resuming a partially emitted record, and
    returns the accepted records, state, and carry;
  - `frameImportBytes` turns a framer's rejection into `ImportPipelineError`.
- Fitness CSV collection and Media CSV, JSON, and XML collection are now configurations of
  `collectImportPage`; AniList uses `importByteReader`. Media shares one page writer and carry
  reader across its collectors. Failures in the rewritten collectors are typed
  `ImportPipelineError`s instead of thrown errors.
- A record over 3 MiB fails whether it is still unframed or framed, and the serialized-record limit
  applies to every collector. Fitness pages now stop before exceeding the page budget, as Media's
  did.
- Deleted: Media's `joinBytes`, `readMediaSourceRange`, `xmlRecordFrames`, and three copies of the
  read/append/limit loop; Fitness's `readCsvPage`; the duplicate-function exemption for the byte
  join.
- Verified: both plugins build through the real plugin compiler with the new entry; new SDK tests
  cover framing, page budget, resume, carry at the end of a source, and both limits; `turbo check`
  and `turbo test` for the SDK, Fitness, and Media; e2e for the Fitness and Media imports.

## Batch 14: One logging path in the client

- The bridge session's `onDiagnostic` is required and has no console fallback; the iframe host
  logs bridge request failures with `Effect.logError`. Entity-watch overflow logs with
  `Effect.logWarning`.
- Lint: `no-console` is an error in `kernel/`, `packages/`, `plugins/`, and `apps/server`, except
  the backend log sink, the sandbox guest's console capture, and tests.
- Verified: a probe file confirmed the rule fires; kernel-client `check` and `test` (16/16 tasks).

## Batch 15: Verify-only checks and one CI validation path

- Every workspace splits `check` (verify only) from `fix` (`bun fmt --write`, `oxlint --fix`); the
  root gains `bun run fix`. The sandbox `fix` also runs `cargo fmt`.
- Docs generate `src/data/configuration.json` through a Turbo `generate` task instead of tracking it.
- CI:
  - `validate.yml` plans with `turbo ls` over the affected filter and runs one
    `validate-workspaces` job; Docker-only suites stay in the image jobs.
  - Runners are pinned to `ubuntu-24.04`; `publish-images` waits for validation and, on tags, for
    release artifacts; website images publish only from the protected default branch without a
    shared cache; Helm-docs verifies its download checksum.
  - `ci/tool-versions.ts` joins `check:tooling`.
- Docker installs with `--frozen-lockfile` and copies the lint configuration the checks need;
  `test:memory` depends on the build only.
- Lint: `no-console` applies to `apps/server/src`, not its command-line tooling.
- Verified: `bun run fix` left no drift; `bun run check` (53 tasks, 37 type-checked projects);
  `check:tooling`. The Docker image build is left to CI.

## Batch 16: Flake measurement

- T25: the hosted OAuth consent submission-error test passed 440 isolated reruns
  (`--rerun-each 40`) and five full kernel-client suites, two run concurrently. No shared harness
  was built.
- `packages/testing/src/dom.ts` no longer closes the shared JSDOM window in `afterAll`; Bun ran it
  after the first `--rerun-each` iteration, so later iterations queried a closed window and failed.
- Verified: `@ryot-app/testing` `check` and `test`; kernel-client suite passes five times.

## Batch 17: Plugin wire readers in the SDK

- `stringValue` (trimmed, non-empty), `numberValue` (finite), and `integerValue` (truncated) join
  `asRecord` and `asArray` in `@ryot-app/plugin-backend-sdk/wire`. Fixture and Media import them;
  their copies, Media's `truncInt`, and a looser string reader in the Media entity-updated automation
  are deleted.
- Verified: `turbo check` and `turbo test` for the SDK, Fixture, and Media; duplicate and unused
  export gates.

## Batch 18: Import failures explain themselves with catalog messages

- `genericImportFailureSchema` no longer has `message`: the kernel recorded only a failure's stage
  code and optional `detail`, so about 80 English failure strings never reached anyone. Failures now
  carry `detail` messages from the plugin catalogs.
- Fitness and Media gained parameterized `import-failure.*` messages (missing or unreadable value,
  unsupported type, unreadable item, no identifier, fetch failure, unresolved season or episode,
  oversized record, and Fitness unit and exercise rules) in all seven locales. Webhook sinks share
  `integration.webhook.*` messages parameterized by provider.
- Fitness CSV readers and the Strong, Hevy, and Movary row parsers return `Result`s; Netflix and
  MyAnimeList row adapters return their failure detail. OpenScale reports a missing date column per
  row instead of crashing the run. Fitness pipeline invariants fail with `ImportPipelineError`.
- MediaTracker no longer carries a failure string in its detail-state capture.
- Verified: `turbo check` for the SDK, Fitness, Media, kernel-backend, and e2e; `turbo test` for the
  SDK, Fitness, and Media; the two edited kernel-backend test files; e2e for Fitness and Media imports,
  Media integrations, and kernel imports.

## Batch 19: e2e in CI

- Provisioning requires UID 1001 to be `ryot-backend`, so e2e cannot run on a GitHub runner host
  (whose UID 1001 is `runner`). The Dockerfile gains an `e2e` stage on the provisioned
  `sandbox-test` image with Chromium, and the prune includes `@ryot-app/e2e`.
- `validate.yml` plans `run-e2e` when `@ryot-app/e2e` is affected or the image inputs change;
  `sandboxd.yml` builds the stage on amd64 and runs the kernel API, other API, and browser suites as
  UID/GID 1001 with the host Docker socket for testcontainers, failing after all three run.
- T33 investigation: an `importRunSteps` SDK helper was built and reverted because the backend
  compiler records executable targets only from plugin-source `step.child`/`step.activity` calls.
- Verified: BuildKit `--check` on the `e2e` target, the widened prune, workflow YAML parsing, and
  `ci/tool-versions.ts`. The image build and suites are unverified until CI runs them.

## Batch 20: Whole-source import failures explain themselves

- `ImportRunFailureReason`'s `input-transformation-failed` gains an optional `detail: Message`.
  `toWorkflowError` turns a stamped `operation-rejected` boundary reason, which an activity's failure
  already carries through its parent workflow, into that reason; the run view prefers it over a lead
  issue's detail.
- Media sources declare their required CSV columns (`missingCsvColumns`, `missingMovaryColumns`,
  `netflixColumns`); `collectMediaCsv` checks them once at the header and rejects missing columns or
  an empty file instead of every row re-checking and throwing. Unreadable JSON or XML documents,
  non-history Spotify files, archives without recognized files, missing Netflix files, and missing
  MyAnimeList uploads reject with catalog messages. A malformed MyAnimeList element is a row failure.
  Internal invariants fail with `ImportPipelineError` or `MediaWorkflowError`.
- Verified: `turbo check` for contract, kernel-backend, kernel-client, Media, and e2e; `turbo test`
  for contract, kernel-client, and Media; the new kernel `workflow-errors` test; e2e for Media imports,
  including a new malformed IMDb export run that fails with the missing-columns detail.

## Batch 21: Provider error audit

- Provider and vendor errors surface as `runtime-failed` diagnostics, log entries, or issue stage
  codes; none is rendered as user text, so they stay diagnostic strings.
- The generic import workflow's failed-item outcome dropped its unread `message` and logs the error
  with `Effect.logWarning`, so commit and provider failures are no longer silent.
- Verified: kernel-backend `check` and the generic import workflow test; e2e for kernel and Media
  imports.

## Batch 22: First CI run fixes

- PR #1893's first `validate-workspaces` run timed out `@ryot-app/testing`'s runner test, which spawns
  two cold Bun DOM processes and a node one (about 4.5 s each on the runner), under Bun's default
  5 s budget. The package test script now allows 20 s, as process-spawning suites elsewhere set
  their own budget. The duplicate in-image run of the same suite is removed from `sandboxd.yml`.
- Locally these runner tests need `PROTO_BUN_VERSION` because their temporary directories sit
  outside the repository, where the proto shim cannot detect a Bun version.
