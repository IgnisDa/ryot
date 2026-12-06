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
