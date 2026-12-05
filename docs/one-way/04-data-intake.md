# Phase 4: Data Intake And Formats

## Today

- **Two import pipelines** (`kernel/backend/src/modules/imports`):
  - plugin sources normalize input into generic write chunks, committed by
    `generic-import-workflow.ts` (~1,050 lines);
  - the kernel-native `data-json` source has its own workflow, `data-workflow.ts` (~790 lines), which
    commits each entity and relationship record in its own activity and each run of consecutive events
    as one independent-mode change set.
  Both commit through `commitImportItem`, at different granularities. `imports/README.md` needs many
  paragraphs to explain the difference.
- **The same split in integrations.** `integrations/README.md`: "Plugin sinks create one run per
  delivery; kernel Data webhooks reuse a run by submission key." The catalog code repeats itself:
  `kernel/backend/src/modules/plugins/catalog/import-sources.ts` and `integration-providers.ts`.
- **Two account data formats.**
  - `ryot-backup` archive: ordered NDJSON sections, written by `backups/export/` (`snapshot.ts`
    ~2,250 lines, `repository.ts` ~840) and read by `backups/restore/writer.ts` (~3,940 lines).
  - `data-json` records: `packages/contract/src/modules/imports/data-json.ts`.
  They share only `backups/data-references.ts` (~260 lines) and the data JSON property and timestamp
  codecs.
- The kernel already ships sandbox scripts of its own: "source-zero" kernel scripts rooted at
  `kernel/backend/src/modules/definitions/kernel-scripts` and registered in `builtin-scripts.ts`
  (`scripts/README.md`).

## Target

- **One import pipeline.** The kernel ships `data-json` and its Data webhook as a source built like any
  plugin source (a kernel script that produces the same generic chunks). `data-workflow.ts` is deleted.
- **One source model for imports and integrations**, with one catalog.
- **One record schema** for backup sections and `data-json` records, with one decoder, validator and
  reference mapper used by export, restore and import. The archive format stays version 1.
- **What users see does not change** (the user's decision): every import source and integration keeps
  its name, inputs, settings, webhook URLs and tokens, run reports and summaries, and none gets slower.
  `data-json` must keep its baseline speed on the shared pipeline; if it can't, stop and ask the user.
- **Restore** (the user's decision): its own command, atomic and silent, built only from the shared
  decoder, validator, mapper and the repository inserts from phase 3.

## Decisions

Decided on 2 Dec:

1. **Generic chunks gain run-scoped keys.** Today a generic record's aliases are local to the record
   (`packages/plugin-backend-sdk/src/imports.ts`: `alias`, `existingOnly`, `match`), while a `data-json`
   document is a graph: relationships and events name entities by document keys
   (`sourceEntityKey`, `entityKey`, `sessionEntityKey`). An intent may name an entity an earlier record
   of the same run committed, by its key; the kernel resolves it from the run's recorded import items.
   Plugin sources can use the same keys. The `data-json` batching of consecutive events into one change
   set becomes a property of the one pipeline, so plugin sources get it too; measure import throughput
   against baseline.
2. **No new authority.** The kernel data source runs under the importing user's principal with the
   kernel definition owner, which is what `data-json` does today: it writes only to definitions already
   available to that user. Kernel scripts already preserve the caller's principal (`scripts/README.md`).
3. **Shared record kinds are entities, relationships and events.** One entity record union covers
   custom (a snapshot), provider reference, bootstrap reference and existing entity. Every other backup
   section stays backup-only: profile, private plugins, installations, pages, saved views, calendar
   overrides, integrations, notification subscriptions, reminders, publications, fold values and
   assistant history. Restore never takes the existing-entity kind, because archive IDs never select
   destination rows.

## Done when

- One import workflow; `data-workflow.ts` and the separate Data webhook path are gone.
- Backup restore and `data-json` import share the record types, the per-record decoder and
  `mapReferences`. Graph validation differs by design: `validateRecords` stays `data-json`'s only,
  because (a) backups must restore cyclic references, which `data-json`'s incremental run-key writes
  refuse; (b) restore refuses the whole archive on any invalid row, while `data-json` fails single
  records and imports the rest; (c) restore streams archives up to 1,088 MiB through staging tables
  and checks references in the database, while `validateRecords` holds the whole graph in memory.
- Import throughput (each family in `e2e/src/api/perf/imports.test.ts`) and restore time and memory
  pass the merge gate.
- The user-facing import and integration E2E files pass without changes to what they submit or
  assert about reports.
