# Phase 5: Plugin Backend API

This is the public authoring surface, so it changes once, after phases 1–4.

## Today

### Kinds of backend code

Default exports across `plugins/**/*.sandbox.ts`:

| Helper                   | Files | Notes                                                                                     |
| ------------------------ | ----: | ----------------------------------------------------------------------------------------- |
| `defineProvider`         |   154 | One file per provider operation; median 17 lines, mostly manifest boilerplate             |
| `defineActivity`         |    51 | `packages/plugin-backend-sdk/src/workflow.ts` ~295: returns `defineWithChanges(definition)` |
| `defineOperation`        |    29 | `packages/plugin-backend-sdk/src/operation.ts` ~12: returns `defineWithChanges(definition)` |
| `defineWorkflow`         |    14 |                                                                                           |
| `defineAutomation`       |    10 | After-hooks                                                                               |
| `defineAutomationPolicy` |     5 | Before-hooks                                                                              |
| `defineScript`           |     3 | `driver.ts` ~37. Two are folds (`plugins/media/backend/media-fold.sandbox.ts`, `plugins/fitness/backend/exercise-records.sandbox.ts`); one is `providers/music/youtube-music/history.sandbox.ts` |

- `defineActivity` and `defineOperation` are the same function under two names.
- Folds have no kind; their contract (`FoldInput`/`FoldOutput` in `plugin-backend-sdk/src/folds.ts`)
  is a convention on a generic script.
- `plugin-backend-sdk/src/agent.ts` has a second `defineScript`, for model-written `execute` code,
  with a different host.
- Crons already point at workflows, and user bootstrap is declarative, so neither needs `defineScript`.
- The manifest's `PluginScript` union (`packages/contract/src/modules/plugins/manifest.ts`, ~737)
  mirrors these kinds, including `kind: "script"` with an `activity` flag.

### Import paths

Imports in `plugins/` (non-test):

- RyotQL from five places: `plugin-kit/ryotql` (64), `plugin-backend-sdk/ryotql` (43),
  `plugin-client-sdk/ryotql` (31), `@ryot-app/ryotql` (18), `@ryot-app/ryotql-recipes` (3+). The three
  SDK `ryotql.ts` files are near-identical barrels.
- Effect from three: `plugin-backend-sdk/effect` (250), `plugin-kit/effect` (93),
  `plugin-client-sdk/effect` (60).
- `@ryot-app/contract` directly (65).

## Target

| Kind                     | For                                                                                    |
| ------------------------ | -------------------------------------------------------------------------------------- |
| `defineOperation`        | Anything that returns `{ output, changes }`, including workflow steps                  |
| `defineWorkflow`         | Long, checkpointed jobs, including crons                                               |
| `defineAutomation`       | After-hooks                                                                            |
| `defineAutomationPolicy` | Before-hooks: decisions only, limited capabilities                                     |
| `defineProvider`         | One module per provider, with a map of its operations                                  |
| `defineFold`             | Folds, with typed input and output the compiler checks                                 |

- `defineActivity` and the plugin-facing `defineScript` are deleted. An operation that declares its
  public description (title, description, hints, auth, demo access) can be called by clients and Ryo;
  one without is internal and callable only from workflows.
- YouTube Music history becomes a provider operation or an operation.
- The assistant's wrapper for model-written code gets its own name and stays internal to the assistant.
- After-hooks and policies stay separate kinds: their inputs, outputs and capability limits differ.
- **One import path per environment.** Environment-neutral code (including RyotQL and recipes) comes
  only from `plugin-kit`; backend-only code from `plugin-backend-sdk`; client-only code from
  `plugin-client-sdk` and components from `plugin-ui-sdk`. Each symbol is exported from exactly one of
  them, and those entry points are the declared aggregation points the root `AGENTS.md` allows.
  Plugins never import `@ryot-app/contract`, `@ryot-app/ryotql` or `@ryot-app/ryotql-recipes`.
- The manifest union, the backend compiler's checks, the CLI, kernel scripts, and the media, fitness
  and fixture plugins change in the same PR, along with `apps/docs` (`plugins/authoring/backend.mdx`
  "Kinds of backend code", `plugins/reference/execution.md`, `plugins/reference/manifest.md`).

## Decisions

Decided on 2 Dec:

1. **One module per provider.** The backend compiler bundles each `.sandbox.ts` entry separately
   (`compiler-bundle.ts`, `compiler-builtins.ts`), so today every per-operation file carries its own
   copy of the vendor helpers it imports. A provider module carries one copy for all its operations and
   gives the compiled-module cache fewer, reused entries. Provider call latency, cold and warm, is part
   of this phase's measurement.
2. **Definitions are the single declaration site.** The plugin manifest repeats them today: for
   example, each entry in fitness's `operations` (`plugins/fitness/manifest/plugin.ts`) restates the
   operation's input and output schemas and script slug, and media's `providers.ts` lists provider
   names and sources apart from the provider scripts. The compiler emits operations, providers, hooks,
   import sources, integration providers and folds from definitions. The authored manifest keeps only
   what has no code: schemas, saved views, memberships, user bootstrap, crons (which name workflows) and
   HTTP rate limits.
3. **`defineFold` carries the fold's declaration** (subject schema, event routing, rollup names and
   types) as well as its run contract; the compiler emits it onto the entity schema. Rollups stay
   visible to RyotQL as they are today.

## Done when

- The six kinds are the only plugin backend helpers, and the manifest union matches them.
- Provider files are one module per provider.
- Each symbol has one plugin-facing import path; plugins import no internal packages.
- `apps/docs` documents only the new surface.
