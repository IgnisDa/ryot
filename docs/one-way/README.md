# One Way Of Doing Things

Plan, **2026-12-02**, written on `perf-follow-up` at `ecff3844a2` for agents that start fresh. This is
an engineering reference. When a phase ships, the owning package README replaces the matching phase
file's content, and the status table below records the PR.

## Start here

- **History.** The plan came out of the T3 thread `9f6b9a8c-21da-426d-9e1e-840f0a0eed56` ("V11 Rewrite
  Size Review"). Read the user's prompts there before planning. The user has stated the rule before:
  - `5e3992cf-d468-4bf6-96cd-aa23a30a88ec` (10 Nov): "I would prefer to keep one way to do things
    instead of multiple."
  - `34da0f1c-d086-4c85-8c7b-ddef7bae9c71` (17 Nov): "I prefer there to be a single way of doing
    things", about running plugins outside the sandbox.
  - `c15ccad4-cae2-4a7a-859b-17bc9214aaed` (8 Nov): "optimize for one process now".
  - `26dfd575-2420-4714-8d0c-1bb69958d9dd` (1 Dec): sandbox settings review; phase 1's design comes
    from it.
- **Measurement.** Use the harness, datasets and rules in
  [performance-follow-up.md](../performance-follow-up.md#measurement-setup). The measurement host's
  access is in thread `34da0f1c-d086-4c85-8c7b-ddef7bae9c71`, not in the repository. Dataset rules
  apply unchanged: aggregates only, never print or commit rows.
- **Branch.** PR #1887 (`perf-follow-up` → `ultra-rewrite`) merges first. Until it does, branch from
  `perf-follow-up`; afterwards from `ultra-rewrite`. One worktree, branch and PR per phase, with the
  commit prefix given in the status table.

## Why

V11 (PR #1832) adds about 1M lines and removes about 149k, which was nearly all of V10. At
`ecff3844a2`:

| Part                                                     |   Lines |
| -------------------------------------------------------- | ------: |
| Unit and integration tests                               |   ~378k |
| E2E tests                                                |    ~87k |
| Production TypeScript                                    |   ~402k |
| Translations, drizzle snapshots, docs, lockfiles, other | ~150k |

Production code by area: `kernel/backend` ~120k, `plugins/media` + `plugins/fitness` ~118k,
`packages/*` ~82k, `kernel/client` ~49k, V10 migration ~12k, `kernel/sandbox` ~10k. Literal
copy-paste is low (about 1.9% of substantive production lines in repeated 8-line windows), and
formatting density matches V10's Rust. The size comes from parallel mechanisms that each do the
same job a different way. The phases below remove them.

## Settled

- The third-party plugin platform stays. Its authoring guide lives in `apps/docs`.
- One way of doing things. Ryot is greenfield: breaking changes and big refactors are allowed. No
  workarounds, shims, compatibility paths, or flags that switch between an old and a new path.
- DRY across each feature and its related features. Shared code moves to the right layer: a
  plugin's own `lib/` or `shared/`, or a package.
- Performance and features are not sacrificed.
- Slimming tests is out of scope for now. Tests of deleted paths are deleted with them.

## Decisions

All decided on 2 Dec. The user made the product decisions and asked for the technical ones to be
decided on their merits; each phase file's **Decisions** section gives the reasoning. Don't reopen
them without new evidence, and ask the user before changing a product decision.

Product decisions (the user's):

1. **2 GiB servers keep working**, with one sandbox slot. See [phase 1](01-sandbox-resources.md).
2. **Sandbox processes stay shared between users**; each run still gets a fresh V8 isolate. See
   [phase 1](01-sandbox-resources.md).
3. **Backup restore is silent and atomic**: no hooks, policies, notifications or reminders; original IDs
   and timestamps are kept and folds are recomputed. It has no code of its own beyond orchestration.
   See [phase 3](03-writes.md) and [phase 4](04-data-intake.md).
4. **A config key must change something in the application**; a key no code reads is removed. All
   keys were read on 2 Dec. See [phase 6](06-dry-and-settings.md#settings).
5. **2.5 GiB servers get one slot**, like 2 GiB servers. See [design.md](design.md#approved-decisions).
6. **User-facing importers and integrations stay as they are**; only their internals change, and
   none gets slower. See [design.md](design.md#approved-decisions).
7. **Duplicate webhook deliveries are ignored for every source** when the sender repeats a submission
   key; nothing else about plugin integrations changes.
8. **Workflows wake only through the job queue.**
9. **Merge gate:** a phase is blocked by a p50 more than 10% slower in its paired run, or by any new
   failure, timeout or refusal. See [design.md](design.md#approved-decisions).

Technical decisions, in summary:

- **Plugin script kinds** become six, each with its own contract: `defineOperation`,
  `defineWorkflow`, `defineAutomation`, `defineAutomationPolicy`, `defineProvider` (one per
  provider) and `defineFold`. See [phase 5](05-plugin-api.md).
- **Execution order**: phases run in sequence, each measured against the phase 0 baseline before it
  merges. Only the parts marked parallel in the table may run alongside.

## Rules for every phase

- Delete the old path in the same PR as the new one.
- Measure before merging, on the same dataset and setup as the baseline, as a paired run of the
  phase's base commit and head. A regression past the merge gate blocks the merge; fix the cause
  rather than working around it. Don't re-measure numbers that are already fresh.
- Follow the root `AGENTS.md` workflow: affected checks, then tests, then review, then
  `.agents/skills/codebase-cleanup`, then `bun run check` and the affected Turbo `--filter` runs.
- Update the owning READMEs and `apps/docs` in the same PR, and this directory's status table.
- Keep version constants unchanged (for example, the backup archive stays version 1).
- Ask the user before widening scope beyond the phase file. A question the phase files don't settle
  goes into the phase 0 design note, or to the user if it is a product decision.
- Run one heavy local job at a time, as described in the performance doc.

## Phases

| Phase                                          | Prefix                 | Depends on | Parallel with                  | Status      |
| ---------------------------------------------- | ---------------------- | ---------- | ------------------------------ | ----------- |
| [0. Design note and baseline](00-design-and-baseline.md) | `[one-way-design]`     | –          | –                              | Done (`387121e105`, approved 2 Dec) |
| [1. Sandbox resources](01-sandbox-resources.md)          | `[one-way-sandbox]`    | 0          | 6a                             | Done; host gate passed ([phase-1](measurements/phase-1.md)) |
| [2. Background execution](02-background-execution.md)    | `[one-way-execution]`  | 1          | 6a                             | Done; host gate passed ([phase-2](measurements/phase-2.md), [local](measurements/phase-2-local.md)) |
| [3. Writes](03-writes.md)                                | `[one-way-writes]`     | 2          | 6a                             | Done; host gate passed ([phase-3](measurements/phase-3.md), [local](measurements/phase-3-local.md)) |
| [4. Data intake and formats](04-data-intake.md)          | `[one-way-intake]`     | 3          | 6a                             | Done; local gate passed ([local](measurements/phase-4-local.md)); host gate passed in the final paired run ([phase-4](measurements/phase-4.md), [final](measurements/final.md)) |
| [5. Plugin backend API](05-plugin-api.md)                | `[one-way-plugin-api]` | 4          | 6a                             | Done; local gate passed ([local](measurements/phase-5-local.md)); host gate passed in the final paired run ([final](measurements/final.md)) |
| [6a. Client and RyotQL DRY](06-dry-and-settings.md#6a-can-start-after-phase-0) | `[one-way-dry]`        | 0          | 1–5                            | Done |
| [6b. Plugin backend DRY](06-dry-and-settings.md#6b-after-phase-5)              | `[one-way-dry]`        | 5          | –                              | Done |

Phases 1–4 sit under the plugin API, so doing them first means the public API changes once.
[Phase 6](06-dry-and-settings.md#settings) records the config key audit and the keys phase 1 removes.
