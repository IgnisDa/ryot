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

- **Field `ownership`, a non-null text value, on `entity`, `relationship` and `event`.** Values are
  relative to the reader: `global` (no owner), `own` (the user the query runs for) and `user` (some
  other user's row). A later `shared` value is a new member, and the `user` value never reaches user
  audiences today, so no existing query changes meaning. Text over a boolean because a boolean
  cannot grow a third state; over JSON because predicates and decoders stay simple.
- **`user` exists for readers acting for no user.** System plugin runs read every user's events and
  relationships of their definitions, and admins read relationships; neither has an "own". Media's
  monitoring sweep (system scope) needs "some user's" versus "global", so it uses
  `neq(ownership, "global")`. Giving those readers `own` would mislabel rows and invite plugins to
  treat them as editable.
- **The kernel computes `ownership` by comparing the owner with the executing user** (`CASE WHEN
  user_id IS NULL THEN 'global' WHEN user_id = $user THEN 'own' ELSE 'user' END`), not by assuming
  every non-null owner is the reader. A future source that admits other users' rows then reads them
  as `user` (until `shared` lands), never as `own`. The row's primary key guards the expression,
  so a left join that matched nothing reads null rather than `global`.
- **`eq`, `neq` and `in` against text literals compile to `user_id` conditions** through an optional
  `compareText` hook on the field binding that only `ownership` implements, so filters keep
  Postgres row estimates and `user_id IS [NOT] NULL` index conditions, and the monitoring sweep's
  `neq(ownership, "global")` is an index condition rather than a post-filter. `neq` is written as
  the exact complement (`user_id IS NULL OR user_id <> $user`), and the executor wraps the result in
  `COALESCE` where a `not` needs a total predicate. An unknown literal (a future `shared`) matches
  nothing for `eq` and everything for `neq`, which is what the computed value gives today. A
  left-joined alias keeps the computed `CASE`, so an unmatched row still compares as null.
- **Raw `userId` is removed from those three tables for every audience**, including the kernel
  and admin audiences. The only kernel reader (entity population watches) now derives the
  population scope from `ownership` and the user it executed for; no admin, publication or
  assistant/agent query read it. Assistant tools and publications use the plugin audience and see
  `ownership` like plugins; publication fields stay limited to public subject columns, so
  `ownership` is not a public presentation field.
- **`RowOwnership` codec** lives with `IsoDateString` in `@ryot-io/ryotql-recipes/codecs` and reaches
  plugins through `@ryot-io/plugin-kit/ryotql`. It lists all three values so a recipe shared between
  scopes decodes everywhere.
- **Fitness `occurrenceSets` drops its `userId` equality** between a set and its occurrence: both are
  events of one session entity, which already belongs to one user.
- **Writers.** The kernel writer is `{ kind: "kernel", actorUserId, scopeUserId, owner? }`, built
  everywhere (tests included) by `kernelWriter(userId, owner?)` in `changes.ts`, so co-editing changes
  one constructor; a global write's actor is null. A mismatch
  fails the commit with `ChangeSetRejected` (`writer`). Inside the commit, `CommitWriter` carries
  both; the actor owns the idempotency key, the plugin settings patch and the signal principal; everything else uses the
  scope. Script writers stay `{ kind: "script", principal }`: the principal is the actor
  (`ChangeSetAuthority.actorUserId`) and writes in its own scope; `DomainWriteChecks` names the
  principal's user `actorUserId` and keeps refusing a stored scope that differs. Co-editing would add
  a script scope and relax those two checks; no field changes shape. `owner` stays the definition
  owner of the schemas, so the user fields are named `actorUserId`/`scopeUserId` to avoid a clash.
- **`executionUserId` is documented as the actor** in the lifecycle hooks reference.
- **No kernel-sent scope enum needs changing.** `DataRelationshipRecord.restore.scope`
  (`global | user`, sent to the data-json import script and exported through Plugin Kit) names the
  scope a restored row is written to; sharing adds grants, not a third owner kind, so it never
  grows. `genericImportEntityIntent.scope` and hook `executionScope` are sent by plugins. Hook entity,
  event and relationship snapshots carry no owner.
- **The provider-import completion hook payload drops `userId`.** It was always the trigger's scope
  user, which is the run's `executionUserId`, so it duplicated the actor while reading like the
  entity's owner. No plugin consumed it; the planner's consistency check and the kernel's
  plugin-membership derivation compared it with the scope user and now rely on the scope alone. A
  hook that needs to know whether the imported entity is global reads its `ownership` through
  RyotQL, so no replacement scope field was added.
