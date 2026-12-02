# Phase 3: Writes

## Today

- **Two change types.** Kernel writers build `Changes` (`kernel/backend/src/modules/changes/changes.ts`,
  ~770 lines). Plugins return a `ChangeSet` (`packages/contract/src/modules/changes/change-set.ts`),
  which `fromScriptChangeSet` translates. Several parts exist only on the kernel type:
  `entities.creates` with provider fields and `match`, `entities.references`, `ensures`, relationship
  `updates`, `ensures`, `deletesById` and `events`, global-entity `paging`/`sweep`/`preserveExisting`,
  `triggers` and `population`.
- **Many commit entry points.** In `changes/service.ts`: `commit` (~line 1939), `commitOnce` (~1956),
  `commitEventsKeyed` (~1984), `commitScript` (~2012). Elsewhere: `commitImportItem` (imports),
  `KernelSignals.commit` (`automations/kernel-signals.ts`), and
  `EntitiesService.persistPreparedSaves`/`persistPreparedDeletes`/`persistPreparedEnsures`
  (`entities/service.ts`, ~783, ~1287, ~1437), used from `entity-import-job.ts`,
  `integration-event-writes.ts` and both import workflows. Event creates commit all-or-nothing or
  one by one (`CommitOptions.events.independent`).
- **A second persistence layer for restore.** `backups/restore/persistence.ts` (~970 lines) inserts
  rows table by table with `db.insert`, because "ordinary repositories expose runtime writes and backup
  reads, not historical restore writes" (`backups/README.md`).
- **The V10 migration** (`apps/server/src/migrations`) writes with set-based `INSERT … SELECT` from the
  V10 tables, with indexes, foreign keys and triggers deferred (PR #1889).

## Target

- **One change type.** The plugin wire format decodes straight into it. Kernel-only parts stay, but
  they are gated by the writer's principal during validation, not by a separate type.
- **One `commit(changes, options)`.** Options cover what the entry points differ by: an idempotency
  key (`commitOnce`), keyed independent events (`commitEventsKeyed`), the script principal
  (`commitScript`) and the import item (`commitImportItem`). `KernelSignals.commit` becomes a caller.
  `persistPrepared*` become internal steps of the commit pipeline.
- **One set-based insert per table**, owned by the table's repository and used by the commit pipeline
  and by restore. `restore/persistence.ts` is deleted.
- **Restore keeps its own semantics** (the user's decision): atomic and silent, with no hooks, policies,
  notifications or reminders, keeping original IDs and timestamps and recomputing folds. It is a
  different command over the same inserts, not a different writer.

## Decisions

Decided on 2 Dec:

1. **The V10 migration stays SQL-to-SQL.** It copies with `INSERT … SELECT` from the V10 tables;
   making repository inserts accept source queries would put a one-time migration's needs into the
   kernel. It already reuses kernel and plugin code for rules (description normalizers, plugin
   identities, kernel definitions), and must keep doing so rather than re-implementing them.
2. **Kernel-only parts all have callers**: collections use `ensures` and `deletesById`; provider
   population uses `updateExisting`, `preserveExisting` and global-entity paging and sweeping; imports,
   integrations and the batch event route use independent events. They stay, gated by principal.
   `relationships.deletesById` (collections only) merges into `relationships.deletes`, whose target
   names a relationship by ID or by endpoints.
3. **Independent event creates stay one option of `commit`.** The batch event creation route
   (`events/routes.ts`) returns an outcome per item, independent of imports. `commitEventsKeyed`
   becomes that option plus an idempotency key.

## Done when

- One change type and one `commit`; the other entry points and `persistPrepared*` are gone.
- `restore/persistence.ts` is gone and restore uses repository inserts.
- `changes/README.md` and `backups/README.md` describe the single path.
- Warm writes, imports, restore time and migration time are no worse than baseline.
