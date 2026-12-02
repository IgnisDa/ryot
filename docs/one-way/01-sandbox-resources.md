# Phase 1: Sandbox Resources

The analysis is in T3 thread `26dfd575-2420-4714-8d0c-1bb69958d9dd` (1 Dec). Read its final message.

## Today

- **Two memory modes.** `kernel/sandbox/src/host/memory-plan.ts` picks "lane" or "shared" from
  visible memory. With default settings: 1.5 GiB or less fails to start; 2 GiB is shared with 1 run;
  2.5 GiB is shared with 2; 3 GiB and up is lane with 2, at most 1 background. Shared mode has no
  interactive reserve, so one background run can block a user's action. The live server ran shared
  mode on 17 Nov with a 2 GiB limit.
- **Overlapping settings**, none set by any Dockerfile, Compose file or Helm chart:
  - `SANDBOX_PER_USER_SIDECARS`: on only in tests; a second way to place runs on processes
    (`kernel/sandbox/src/host/supervisor.ts`, around line 205).
  - `SANDBOX_IMPORT_CONCURRENCY`: described as "across all instances", but one backend process owns
    each database.
  - `SANDBOX_WORKER_CONCURRENCY`: above 2 adds no runs at the default budget (each run reserves
    298 MiB), but opens 3 more database connections per unit.
  - `SANDBOX_MEMORY_BUDGET_MIB`: the one that decides capacity; capped at half the visible memory.
- **Priority enforced in three places:**
  1. the job queue: background replays get at most half the workers, but fold jobs bypass that with
     their own limit of 4 (so the sandbox README's "background runs take at most half" is wrong);
  2. memory admission, in lane mode only;
  3. the native sidecar: CPU slots and thread priority.

## Target

- **One memory plan based on slots.** A slot holds a run (298 MiB), its process (128 MiB) and its
  host-call memory (173 MiB): 599 MiB. After the two always-on processes (256 MiB), 2 GiB gives 1
  slot and 3 GiB or more gives 2, as today; 2.5 GiB drops from 2 to 1. Both modes, the per-lane pools
  and the headroom rule go. How host calls share a slot's memory needs design and measurement.
- **One admission rule.** Interactive waits first; background gets at most `max(1, slots − 1)`. It
  replaces the job-queue and memory rules; the sidecar handles only CPU order. With 1 slot, an action
  can still wait for a running background job, as today.
- **One setting**, `SANDBOX_MEMORY_BUDGET_MIB`. Workers, imports and database connections follow the
  slot count. Remove `SANDBOX_PER_USER_SIDECARS`, `SANDBOX_IMPORT_CONCURRENCY` and
  `SANDBOX_WORKER_CONCURRENCY` from config, `apps/docs/src/data/configuration.json` and
  `e2e/src/support/provisioning.ts`. E2E sets only memory and needs about 3.2 GiB to keep 5 slots.
- Phase 2 rebuilds the job queue and must keep this single rule as the only priority mechanism.

## Decisions

Decided on 2 Dec:

1. **2 GiB servers keep working** (the user's decision). They get 1 slot.
2. **Processes stay shared between users** (the user's decision). Remove `SANDBOX_PER_USER_SIDECARS`
   and the per-user placement code. Each run still gets a fresh V8 isolate.
3. **Background limit `max(1, slots − 1)`.** At 1 slot it matches today's shared mode and at 2 slots
   today's lane mode (2 runs, at most 1 background). At 3 or more slots background gets at least 2, so
   folds keep the concurrency T3 thread `9c061dfc-76fa-441c-b990-a98d423f8fbb` found the
   `workers − 1` rule took away; that rule counted workers, not slots. Fold latency at 2 and 3+ slots
   is part of this phase's measurement.
4. **2.5 GiB servers get one slot** (the user's decision). Shrinking slots to give them a second one
   back is separate work after this phase, done only with measurements.

## Done when

- `memory-plan.ts` has one plan; there is no mode.
- The three settings are gone everywhere, including docs and e2e.
- Priority is enforced in one place; the sandbox README describes it correctly.
- `reserveRun` waits and warm-write p50 are no worse than baseline at 2 GiB and 4 GiB.
