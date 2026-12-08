# 03 · User pages after an upgrade

Starts after phase 01 has merged.

## Goal

User-authored pages and shared pages keep working after a release changes the page compiler, the
bridge or the SDK runtime.

## Today

- Page sources are kept (`draftDefinition`, `publishedDefinition`); compiled artifacts store their
  compiler and bridge versions (`kernel/backend/src/schema/tables/client-artifacts.ts:21-24`), and
  artifact reuse compares them exactly (`kernel/backend/src/modules/pages/bundles/repository.ts:26-29`).
- Snapshot publications freeze page code, kernel renderer code and runtime entries
  (`kernel/backend/src/modules/publications/README.md:32-33`).
- No recompile-on-upgrade pass was found, but this needs confirming: an exact-version miss may
  already trigger a fresh compile.

## Work

1. Find out exactly what happens today to a page, a live publication and a snapshot publication when
   the compiler or bridge version changes. Write it down under Decisions.
2. Make pages and live publications recompile from their stored source when their artifact was built
   by an incompatible compiler, through one mechanism (lazily on preparation or once at startup;
   pick one and justify it).
3. Snapshot publications freeze data. Decide whether their code can be rebuilt for the current
   runtime while keeping the frozen data. If keeping a snapshot working needs a product decision (for
   example telling the owner it needs refreshing), stop and report the options.
4. Update the pages and publications READMEs.

## Done when

- Tests simulate an artifact built by an older compiler or bridge version and show the page and
  publications still render.
- Affected package checks and tests pass, plus the pages and sharing e2e files.

## Decisions

_Filled in by the implementer._
