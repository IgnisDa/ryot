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
