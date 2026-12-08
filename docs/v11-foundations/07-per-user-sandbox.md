# 07 · Per-user sandbox processes

## Goal

Ryot Cloud lets every user install their own plugins, which run in sandbox processes. A plugin that
escaped its V8 isolate must not reach another user's runs.

## Today

- Every run gets a fresh isolate, but processes are shared per trust (`system`, `user`) and snapshot
  tier (`core`, `data`, `full`): `sandboxInstanceKey(trust, tier)` (`kernel/sandbox/src/host/instance.ts:3`),
  used by the supervisor (`kernel/sandbox/src/host/supervisor.ts:200-211`).
- Two core processes are resident; data and full tiers are lazy, shared by every user, reserve
  128 MiB each, start within 10 s and idle out after 60 s. Idle lazy processes are closed when a run
  needs their memory (`kernel/sandbox/README.md`, Isolation And Capacity).
- The slot plan already budgets one 128 MiB process per slot (`kernel/sandbox/src/host/memory-plan.ts`).
- The sandbox README says it does not guarantee isolation between users sharing one sidecar address
  space. User-trust code is user-installed plugins and model-written `execute` code.
- Private plugin installs need Pro, and Ryot Cloud's Pro key covers the whole instance.

## Work

1. **Placement.** User-trust runs go to a process dedicated to the run's owner; system-trust runs
   keep the shared processes. Decide what happens to the resident user-trust core process (dedicated
   per user and lazy, or otherwise) and justify it with the memory plan.
2. **Memory.** Per-user processes must stay within the existing slot plan: a process is reserved
   when its owner's process is not running, and idle processes are closed least recently used. Do not
   add a setting or a second mode.
3. **Connection binding.** Confirm, and enforce if needed, that a process can only address the
   sessions admitted to it, so a compromised process cannot issue host calls for runs placed in
   another process.
4. **Crash recovery and quarantine** keep working per owner (see Recovery in the sandbox README).
5. **Measure** the cold start of a user's first run in the Linux sandbox image, before and after,
   and the effect on an interactive user-trust run (a private plugin operation and an assistant
   `execute`). Report the numbers. If a cold start adds more than about one second to an interactive
   run, report it before going further.
6. **Docs.** Update the sandbox README isolation statement and capacity section, and any docs that
   describe isolation for self-hosters.

## Done when

- Two users' user-trust runs never share a process; system plugin runs are unaffected.
- Sandbox and backend tests cover placement, eviction under memory pressure and recovery.
- Affected package checks, tests and integration tests (`*.integration.test.ts` with the sandbox
  sidecar) pass, plus the private plugin and assistant e2e files.

## Decisions

_Filled in by the implementer._
