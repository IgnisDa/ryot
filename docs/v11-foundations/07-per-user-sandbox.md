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

- **Process key.** User-trust runs go to `user/<owner>/<tier>`; system-trust keys stay
  `system/<tier>` (`kernel/sandbox/src/host/instance.ts`). The owner is the user
  `sandboxUserIsolationIdentity` names: the plugin revision's owner, which the principal schema
  already requires to equal the execution user, or the agent subject's user. Crash quarantine
  already keys on the same identity, so placement and quarantine agree. A user-trust principal with
  no identity fails placement with `invalid-input` instead of falling back to a shared process.
- **No resident user process.** A shared resident user core process cannot serve one owner, and a
  resident process per user would grow with the user count, so every user-trust tier is lazy and per
  owner. Only the system core process stays resident.
- **Memory stays within the slot plan.** The 128 MiB the plan reserved for the resident user core
  process now admits one lazy process beyond the slots, so an idle owner's process can stay warm
  while every slot runs. Admission capacity, slot counts, the minimum budget and the deployment
  docs table are unchanged; only the idle reservation drops by 128 MiB. Every lazy process still
  reserves 128 MiB at start, so the process count is bounded by memory, and a shortfall closes the
  least-recently-active idle process as before. No per-owner cap or setting was added.
- **Admission lost wake-up fixed.** A failed admission signals memory pressure, and
  `Deferred.doneUnsafe` resumes the reclaim fiber synchronously, so an idle process could close and
  release its bytes before the waiting run was queued, leaving it waiting with memory free.
  `reserveRun` now grants once more after queuing. Per-owner processes make reclaims routine, which
  exposed it; the reclaim test fails without the fix.
- **Connection binding needed no change.** Each generation keeps its own run map and each client
  connection its own handle registry; frames naming any other handle are dropped before reaching a
  host-call gate. A supervisor test now checks that a process cannot address another owner's run.
- **Quarantine stays with its owner.** User-trust crashes were charged to `user:owner:<owner>` and
  to a global `user:content:<digest>`, which blocked another owner who installed the same archive
  and held them behind the first owner's probation lease. The global key protected a shared process
  that no longer exists, so the content key is now `user:owner:<owner>:content:<digest>`. The owner
  key still quarantines all of an owner's code after three crashes, as before; the owner-scoped
  content key never blocks on its own, but keeps the owner and content pair the identity model and
  system namespace use.
- **Recovery per owner.** Restart backoff, the healthy epoch and recovery rounds already belong to
  one process key, so they are per owner with no code change.
- **A suspended owner's process waits for its healthy epoch.** A suspended run with no healthy
  epoch starts its owner's process and returns; the epoch then needs that process to stay up for
  the stable period. Shared resident processes guaranteed that before, but an owner's idle process
  could be reclaimed under memory pressure, or idle-closed if the idle limit were shorter than the
  stable period, and never recover. The supervisor now marks the process key as awaiting its epoch,
  and a marked process is not idle, for both idle expiry and reclaim, until the epoch is set. This
  pins at most one 128 MiB process per suspended owner for one stable period; suspension needs three
  collateral failures, so that is rare.
- **Supervisor records are kept.** A record for an owner with no process, no recovery round and no
  backoff could only be dropped by also dropping its healthy epoch, and a suspended execution
  resumes on its next retry only if that epoch is still there: the process that set it idles out at
  about the same time, and the retry comes later from the job queue. Dropping records would bring
  back the stall above. Records are small and bounded by owners times three tiers, and the gauge
  sample now walks them once per tick into per trust and tier buckets.
- **Metrics stay per trust and tier.** Sidecar gauges now sum every owner's process of a trust and
  tier; no owner attribute is added (cardinality and user IDs in telemetry).
- **The daemon is unchanged.** The sidecar needs no owner, so its command line and protocol keep
  `--trust user`; only the backend's placement changed.
- **Native recovery tests reworked.** Collateral recovery now needs crashes in the victim's own
  owner's process, so the native collateral test crashes same-owner culprits and lifts the owner's
  quarantine before the fourth crash, and the healthy epoch comes from the owner's own run. The
  cross-account quarantine test now asserts the opposite: another owner's copy of the plugin runs.
- **Cold start measured, well under the one-second gate.** Before, user-trust runs reused the
  resident process; after, an owner's first run in a minute starts a process. Two measurements, 25
  samples each, medians:
  - Linux, confined: a minimal image built from this checkout's sidecar and launcher and
    provisioned with `provision.sh`, run as UID 1001 under Docker's default seccomp (Docker Desktop,
    4 CPUs). A Bun harness spawns the launcher, waits for `ready`, sends a real compiled operation's
    run frame, then a second run on the same process. Spawn to `ready` 17 ms; first run on a fresh
    process 34 ms end to end against 13 ms on a warm one, so a cold start adds about 20 ms. A run
    taken while the machine's load was above 8 gave 52 ms against 21 ms.
  - Full backend stack (`SandboxExecutor.run`, admission, supervisor, host call), macOS development
    sidecar: a private plugin operation took 13 ms before, for first and repeat runs alike. After,
    an owner's first run takes 34 ms and later runs 14 ms; an assistant `execute` principal measured
    the same (33 ms and 13 ms).
