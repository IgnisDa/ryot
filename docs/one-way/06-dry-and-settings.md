# Phase 6: DRY And Settings

The pairs below come from a scan of production code for shared 6-line windows (ignoring imports and
comments) at `ecff3844a2`. Counts are windows shared, a rough measure. Re-scan before starting; the
earlier phases will change the backend lists.

## 6a. Can start after phase 0

These touch files phases 1–5 don't.

**Between plugins → packages**

| Files                                                                                                                                      | Move to                    |
| ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| `plugins/fitness/client/analytics/rankings.tsx` ↔ `plugins/media/client/analytics/rankings.tsx` (24); `plugins/fitness/client/analytics/workout-drill.tsx` ↔ `plugins/media/client/analytics/records.tsx` (14) | `plugin-ui-sdk`            |
| Query recipes repeated across `plugins/*/shared/*-recipes.ts` and `plugins/*/manifest/saved-views.ts`                                     | `packages/ryotql-recipes`  |

**Inside the media plugin → its own shared code**

- `plugins/media/client/media/flat-schema.tsx`, `episodic-schema.tsx`, `group-schema.tsx` and
  `creator-schema.tsx` (pairs share 20–83 windows): one screen with per-shape parts.

**Kernel and packages**

- RyotQL query trees: `packages/contract/src/modules/ryotql/authored.ts` (~660 lines) and
  `language.ts` (~730) share 70 windows. The authored tree is the resolved tree plus parameters,
  controls and choices. Define both from one parameterized definition.
- `kernel/backend/src/modules/ryotql/folding.ts` repeats `language.ts` (36 windows).
- `packages/kernel-renderers/src/collection-card-results.tsx` ↔
  `packages/plugin-client-sdk/src/presentations/entity-results.tsx` (15).
- `kernel/client/src/modules/ui/schema-form-icons.tsx` ↔
  `packages/plugin-client-sdk/src/entity-editor/schema-form-icons.tsx`.
- `kernel/client/src/modules/pages/bridge/session.ts` ↔ `kernel/client/src/modules/pages/runtime/iframe-host.tsx`
  (29) and `packages/plugin-client-sdk/src/bridge/session.ts`.
- `kernel/client/src/modules/auth/forms.tsx` ↔ `kernel/client/src/routes/reset-password.tsx` (14).
- `packages/ryotql-recipes/src/entity-picker.ts` ↔ `provider-entity-links.ts` (13).

## 6b. After phase 5

Phase 5 rewrites these files, so do them on the new API.

**Between plugins → `plugin-backend-sdk`**

- The import entry workflows: `plugins/fitness/backend/imports/import.sandbox.ts` ↔
  `plugins/media/backend/imports/import.sandbox.ts`.
- Policy skeletons: `plugins/fitness/backend/automations/workout-exercise-policy.sandbox.ts` ↔
  `plugins/media/backend/automations/consumption-policy.sandbox.ts`.

**Inside the media plugin → `plugins/media/backend/lib/`**

- Provider helpers per vendor: TMDB `movie/tmdb/shared.ts` ↔ `show/tmdb/shared.ts` (16); AniList and
  MyAnimeList `anime/*` ↔ `manga/*` (15, 17); Hardcover `book` ↔ `book-group` (13); Giant Bomb
  `company` ↔ `person` ↔ `video-game-group` (12–14); iTunes ↔ Listen Notes podcasts (13).
- `automations/radarr-push.sandbox.ts` ↔ `sonarr-push.sandbox.ts` (26).
- `imports/goodreads.ts` ↔ `storygraph.ts` (20); `imports/netflix.sandbox.ts` ↔ `spotify.sandbox.ts` (12).

**Inside the fixture plugin**

- `providers/move/pokeapi/*` ↔ `providers/pokemon/pokeapi/*` (15–17).

## Settings

The user's rule: a config key must change something in the application; a key no code reads is
removed. Every key was traced on 2 Dec from `kernel/backend/src/platform/config/definition.ts` through
`service.ts`, which regroups some of them (S3 into `fileStorage.s3`, OIDC into `server.oidc`, SMTP
into `server.smtp`), to the code that reads the result. All 58 keys are read and change behavior, so
none is removed for being unread. Re-check after each phase, since a phase can leave a key unread.

Phase 1 removes three keys as part of its design, not because they are unread:

| Setting                      | Becomes                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| `SANDBOX_PER_USER_SIDECARS`  | Shared processes, the user's decision                                    |
| `SANDBOX_IMPORT_CONCURRENCY` | Derived from the slot count                                              |
| `SANDBOX_WORKER_CONCURRENCY` | Derived from the slot count; e2e (`e2e/src/support/provisioning.ts`) sets only memory |

Phase 2 keeps every `AUTOMATIONS_*` key meaningful: `AUTOMATIONS_RETRY_WINDOW_DAYS` and
`AUTOMATIONS_HISTORY_RETENTION_DAYS` apply to after-hook job retries and to the one script-run history
table; `AUTOMATIONS_MAX_DEPTH`, `AUTOMATIONS_MAX_RUNS` and `AUTOMATIONS_BATCH_MAX_ITEMS` keep bounding
the planner.

## Out of scope

`apps/website` (marketing and billing) has its own stack (zod, react-query, react-router, express,
dayjs). It's a separate app.

## Done when

- The pairs above share one implementation, at the layer named.
- A re-scan shows no new cross-package or cross-plugin pairs.
- No config key is left unread.
