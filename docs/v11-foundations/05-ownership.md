# 05 · Ownership instead of `userId`

## Goal

Sharing between users (public reviews, shared collections, grants) can be added after v11 without
breaking plugins.

## Today

- Every user-data row has one owner in `userId`; `null` means global provider data
  (`kernel/backend/src/schema/tables/entities.ts:24,73`, `events.ts:23`).
- RyotQL reads are scoped centrally by `CatalogUserPolicy` (`kernel/backend/src/modules/ryotql/catalog.ts:140-157`,
  `executor.ts:725-757`).
- RyotQL exposes `userId` on entity, relationship and event (`packages/ryotql/src/catalog.ts:480,516,744`),
  and plugins and the SDK treat `isNotNull(userId)` as "mine and editable", for example
  `packages/plugin-client-sdk/src/entity-editor/recipes.ts:133`,
  `packages/plugin-client-sdk/src/entity-editor/entity-editor.tsx:184`,
  `plugins/media/shared/user-media-library.ts:29`, `plugins/media/shared/media-recipes.ts:161`,
  `plugins/fitness/shared/library-recipes.ts:35`. Find them all.
- Writes assume owner equals writer: `ChangesWriter` (`kernel/backend/src/modules/changes/changes.ts:43-50`),
  the check at `kernel/backend/src/modules/changes/write-context.ts:386`, and
  `kernel/backend/src/modules/changes/authority.ts:41-46`.

## Work

1. **Ownership field.** Replace the raw `userId` that plugin-audience RyotQL sees with a derived
   ownership value that says whether a row is global or the user's own, shaped so a later "shared"
   value is additive. Decide name and type. Check which audiences (kernel, plugin, publication) read
   `userId` and keep raw access only where the kernel genuinely needs it.
2. **Migrate every caller** in the SDK, plugins, kernel renderers and recipes.
3. **Actor and owner.** Give `ChangesWriter` and the write context separate actor and owner (scope)
   users, still required to be equal, so co-editing later relaxes one check instead of reshaping the
   API. Document plugin hooks' `executionUserId` as the actor.
4. **Write down the invariant** in `kernel/backend/src/modules/ryotql/README.md` and the plugin
   queries reference: default visibility for user and plugin audiences is "own and global"; shared
   data will only arrive through explicit new sources.
5. Check whether any scope enum the kernel *sends* to plugins (for example
   `packages/plugin-backend-sdk/src/imports.ts:155`, `packages/contract/src/modules/data-records/records.ts:132`)
   would break plugins if a value were added later. Values plugins send to the kernel are additive
   already; change only what the kernel sends, and only if needed.

## Done when

- No plugin-facing query or SDK path reads raw `userId` to decide ownership.
- Affected package checks and tests pass, plus the e2e files for libraries, the entity editor and
  collections.

## Decisions

_Filled in by the implementer._
