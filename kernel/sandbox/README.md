# Sandbox

The sandbox isolates script activations. It owns the `ryot-sandboxd` daemon and its launcher
(`native/`), the trusted guest runner evaluated inside each isolate (`src/guest`), the parent/daemon
messages and runtime limits (`src/protocol`), and the backend-side host that
supervises daemons, admits runs, validates host calls, and bounds execution files (`src/host`).

`SandboxExecutor.run` executes one validated activation for a `SandboxPrincipal`, the runtime-facing
part of the backend's execution principal. The host never loads plugins, resolves authority, decides
product eligibility, or implements product capabilities; the backend provides them through these ports:

| Port                        | Supplies                                                                                |
| --------------------------- | --------------------------------------------------------------------------------------- |
| `SandboxHostConfig`         | Run identity, temporary directory and the slot plan                                     |
| `SandboxHostCallScope`      | The bound that host-call work runs under (the backend's database lease)                 |
| `SandboxHostFunctions`      | Per-run host functions, bound to the execution and limited to its eligible capabilities |
| `SandboxExecutionAuthority` | The trust tier of a principal, reloaded from persisted authority                        |
| `SandboxStateStore`         | Shared, expiring recovery, quarantine, and crash state, updated atomically per key set  |

## Isolation And Capacity

The Rust sidecar runs each invocation in a fresh isolate. The sidecar and backend use a duplex inherited socket with framed messages. An execution-scoped host-call gate validates each operation, and sealed SDK bindings expose only the approved host surface.

Processes are keyed by trust and snapshot tier, and user-trust processes also by owner. System-trust
processes are shared by every user. A user-trust run (a private plugin, its build, or model-written
`execute` code) goes to a process dedicated to its owner, the user its isolation identity names, so code a
user installed never shares an address space with another user's runs. Each connection addresses
only the runs admitted to its own generation: frames naming any other handle are dropped before they
reach a host-call gate, so a compromised process cannot issue host calls for runs placed elsewhere.

Capacity is counted in slots. `planSlots` in `memory-plan.ts` plans them once, at startup, from
`SANDBOX_MEMORY_BUDGET_MIB`:

- The budget cannot exceed half of effective memory. Without it, the budget is the smaller of 1536 MiB
  and that half; unknown effective memory fails startup.
- The resident system core sidecar and one lazy process take 256 MiB. Each slot holds one run:
  208 MiB of isolate headroom, stacks and staging, the run frame, arriving host calls and the final
  result.
- Everything left is host-call memory, one pool that all runs share. It must fit the largest inline
  batch (188 MiB), with more than one slot also the largest single call (96 MiB) beside it, and
  68 MiB per slot. A budget that cannot hold one slot with that pool fails startup. With the default
  budget, 1.5 GiB of memory gives one slot, 2 GiB two, 2.5 GiB three and 3 GiB or more four.
- Everything else follows the slot count: job kinds whose handlers run sandbox scripts take one job
  per slot, each sidecar lane has one worker thread per slot, and the backend's database pools are
  sized from it.

`SandboxSidecarAdmission.reserveRun` is the only admission gate and the only place priority is
decided. It takes a slot when one is free; otherwise the run waits in its lane's FIFO queue. An
interactive waiter is served before a requested one, and a requested one before a background one,
until the oldest waiter of a later lane has waited 30 seconds with no run of its lane admitted
meanwhile; it then takes the next slot open to its lane. Requested and background runs, overdue or
not, together hold at most `max(1, slots - 1)` slots, so with two or more slots they never take the
last free slot. With one slot an action can still wait for one of them. While a person uses the
server they start only on one slot: from the first interactive run until 30 seconds after the last
one ends. Runs already holding other slots finish. Computed queries, which open pages repeat on their
own, run as interactive but do not count as use. The job queue orders the jobs of a kind by the same
lanes, and the sidecar only orders CPU, between interactive runs and all others.

- A slot is reserved together with the bytes of its run and, when its process is not running, of that
  process, so admission never overcommits the planned memory. Waiters hold no partial reservation.
  A run whose bytes do not fit because idle lazy processes hold them asks the supervisor to close the
  least-recently-active idle lazy process, never one with runs, waiting attempts, recovery, or an
  admission lease.
  Lazy processes beyond the reserved one take the bytes of slots that hold no run, so runs in
  different lazy processes may wait for each other before every slot is used.
- Host-call memory (`host-call-memory.ts`) is granted by lane, then in order. With more than one slot,
  one run holds at most the pool minus the largest single call, and so do all requested and
  background runs together, so an interactive run always finds room for a call. A request its share
  cannot fit yet is passed over; one that waits for the whole pool is not. Inline batches keep their
  evidence until the run ends, and evidence always leaves room for the largest single call, so runs
  holding evidence cannot block each other.
- A run keeps its lease while its host calls settle, so no host call may start a run: live runs bind
  and inline batches settle only activity and diagnostic capabilities, which start none, and service
  capabilities are dispatched by the workflow body.
- At most 64 runs wait for admission, holding nothing; past that bound a reservation fails at once
  with `resource-unavailable`, which callers report rather than retry.
- Only the system core sidecar is resident. System data/full tiers are lazy and shared by every
  user; every user-trust tier is lazy and per owner, so an owner's first run after a minute idle
  starts its process. Each lazy process reserves 128 MiB until confirmed exit. Startup is bounded to
  ten seconds, idle lifetime to 60 seconds; recycling occurs at 10,000 executions or the assigned RSS
  limit.

Every execution carries a lane, `interactive`, `requested` or `background`, chosen by its initiating backend path and never by script kind, context, archive data or host-call arguments. Provider search, plugin operations, HTTP writes and imports, and population or translation for an entity a live session is viewing are interactive; imports a person starts, and the populations and folds they queue, are requested; integrations, cron, user bootstrap and plugin installation are background. Fold jobs run in the lane of the write that queued them, but never as interactive. A repeated request for queued work raises it to the later request's lane. A plugin build declares on the lane its caller passes to `PluginSourceBuilder`. Child and kernel-child workflows, durable host calls and lifecycle writes inherit their parent's lane; before-stage and required after-stage automation runs use the lane of the command that created their trigger, and async after-stage runs are background. The lane is part of every lifecycle command's causation (persisted on automation triggers) and of the sandbox workflow, queue and translation payloads, so replay, recovery and restart keep it. A missing lane fails decoding. The admission lease uses the lane the run was reserved with, and the Rust run frame carries every other lane than interactive as background; Rust runs background workers at lower thread priority. The backend frame writer sends control frames first, then alternates host-result frames between lanes, interactive first. Because the sidecar preallocates each chunked message at its first part, the writer starts a chunked message only while those still in flight fit the sidecar's 64 MiB per-connection cap. Non-interactive messages leave 12 MiB of that free for one maximum interactive host result.

On Linux, the launcher path is fixed at `/usr/local/libexec/ryot-sandbox-launcher`. The launcher, executable, and snapshots are fixed and root-owned; runtime UIDs are 1001/1002, with isolates running as UID 1002. Isolates are non-dumpable, have core dumps disabled and no environment, and inherit only the socket. Seccomp is mandatory. The daemon uses Landlock when supported. The launcher verifies pidfd identity and attestation before terminating a child; failure of a required control stops startup. On non-Linux systems, the sidecar runs from `dist/` and execution is explicitly unconfined.

## Capability Selection

A run binds only declared capabilities that the backend supplied for it, then drops filesystem grants
and workflow-dispatched capabilities from live executions. Inline durable requests
are limited to the capabilities the backend lists for the run. Reserving a run resolves its authority once;
that outcome places the run and covers every host call it makes, including inline durable settlement,
so a revocation applies from the next run.

## Execution Files

Filesystem capabilities come from compiler-derived execution metadata, but metadata does not name or authorize paths. The kernel supplies trusted artifact resources separately; without an artifact resource grant, reads fail with `missing-artifact-grant`. Scripts address files by logical keys, not paths. Backend file opens use no-follow semantics.

| Capability      | Grant                                              |
| --------------- | -------------------------------------------------- |
| `artifact-read` | Read-only access to one kernel-owned artifact.     |
| `scratch`       | Read/write access to the execution's scratch area. |

Artifact reads use 1 MiB slices; scratch writes are limited to 256 KiB. Before decoding a write, the backend reserves the combined pending and committed scratch quota of 5 MiB. Cleanup runs on every exit. Harvest accepts only the exact named files reported as completed. After all manifest, directory, descriptor, and size checks pass, their pinned bytes go directly to workflow storage. The aggregate buffers are bounded by the 5 MiB scratch quota and fit within the per-run stack and staging allowance. Storage returns opaque handles. Consumers resolve a handle only against its trusted parent execution. Public results omit harvest metadata.

## Recovery

Recovery state, restart backoff and the healthy epoch belong to one process key, so a user-trust
process failing affects only its owner's runs. `SandboxStateStore` holds sidecar recovery state with
a failure count capped at three. State exists only once a collateral failure is recorded: reads of a
run without it store nothing, and the run returns no recovery identity, so its caller has nothing to
clear. Reaching the cap suspends the queue until a healthy epoch. A process started for a suspended
run is not idle until it has run long enough to set that epoch, so neither idle expiry nor memory
reclaim closes it first. Recovery uses stable, exclusive probes. Crash quarantine charges a
user-trust crash to its owner and to that owner's copy of the content: three crashes in ten minutes
on either key block every run carrying it for one hour, after which those runs are probation probes
that run exclusively. Quarantine never crosses owners, even for identical content. System recovery
state has a separate namespace. User-store failures fail closed.
User-tier isolation identifies pinned plugin code by owner and executable-set digest, and user-owned
agent code and plugin builds by their user and compiled-content hash. Neither requires a plugin
revision; crash quarantine uses this isolation identity.

## Limits

Runtime and compiler limits are set by their owners, not environment settings. The sandbox owns the limits below; a run may declare its own context bound in `SandboxRunInput.contextBytes`, within the runner request limit. Host capabilities that return owner data take their result bounds from the owner's limit in `@ryot-io/contract`: plugin configuration (`modules/plugins/plugin-config`), plugin user settings (`modules/plugins/user-settings`), OAuth token responses (`modules/oauth-connections/schemas`), and integration settings and pages (`modules/integrations/schemas`).

| Boundary                                                            |                                      Limit |
| ------------------------------------------------------------------- | -----------------------------------------: |
| Source / manifest / compiled JavaScript                             |                   256 KiB / 16 KiB / 1 MiB |
| Compiler concurrency / CPU time / sampled Linux process-tree memory |                    2 / 5 seconds / 768 MiB |
| Compiler diagnostics                                                |                      100 entries / 256 KiB |
| Local replay timeout / default context / final result / declaration |        30 seconds / 64 KiB / 4 MiB / 5 MiB |
| Runner request                                                      |                                      2 MiB |
| Admission waiters / background wait before it precedes interactive  |                            64 / 30 seconds |
| Quiet time before background work uses more than one slot           |                                 30 seconds |
| Host calls / HTTP subset / in-flight calls                          |                             1,000 / 50 / 4 |
| Journal / entry / chunk / maximum reads / fetched data              | 100 MiB / 12 MiB / 1 MiB / 2,048 / 200 MiB |
| Host-call request / response / durable response                     |                    1 MiB / 10 MiB / 12 MiB |
| HTTP request / streamed response / attempt timeout                  |                 1 MiB / 10 MiB / 8 seconds |
| Rate-limit and retry waits of one `httpCall` outside a workflow     |                                 10 seconds |
| Console logs                                                        |     500 entries, 8 KiB each, 256 KiB total |
| `log` and `span` observability                                      |     500 entries, 8 KiB each, 256 KiB total |
| Cache key / value / maximum TTL                                     |              256 bytes / 256 KiB / 30 days |
| Scratch quota / write                                               |                            5 MiB / 256 KiB |
| Isolate heap / external memory / CPU                                |               64 MiB / 16 MiB / 30 seconds |
| Sandbox `executeRyotql` result                                      |                                      1 MiB |

External memory counts the buffers a script still holds: V8 collects garbage before a buffer that does not fit ends the run.

Compiler memory is sampled proportional set size in the Linux production image, not a cgroup hard ceiling. Non-Linux development keeps process, timeout, and concurrency bounds without claiming portable memory enforcement. Calls beyond per-session concurrency wait; cumulative budgets still apply. Each host call takes a permit from host-call memory covering its decoded arguments and its result before decoding arguments. An inline batch takes its arguments first and its results once it is known to settle here, and defers when either wait passes 500 ms. When the reply is written, the permit shrinks to the size of its frame; it ends when the sidecar reports in a `hostResultTaken` frame that the isolate took the result, or when the reply is purged. The sidecar encodes one message of a run at a time, which bounds what arrives before a permit is granted. Every host capability declares its result bound, and the backend enforces an owner's limit where the value is produced. Sandbox `executeRyotql` results are cut to pages within the RyotQL `sandbox` page budget (`PAGE_BUDGET_BYTES` in `@ryot-io/ryotql/paging`), which also bounds that capability's result. Session registration and removal are identity-aware so replacement, expiry, interruption, or a late finalizer cannot evict a newer session.

## Daemon

The backend uses `Bun.spawn` for one sidecar per process key (see Isolation And Capacity) with an empty environment
and the protocol socket on descriptor 3. `Bun.connect` owns the parent descriptor; the frame writer
handles partial writes and resumes on drain. Disposal shuts down the write half, waits for process
exit, and closes the socket. The command is:

```
ryot-sandboxd --generation <n> --snapshots <dir> --tier core|data|full [--trust user|system]
  [--threads <per lane>] [--queue <per lane>] [--max-active <n>] [--memory-budget <bytes>]
  [--max-executions <n>] [--max-rss <bytes>] [--grace-ms <ms>]
```

Startup verifies the tier snapshot against the digest manifest compiled into the binary, then on
Linux applies Landlock and seccomp before V8 or any other thread starts. Only
`ENOSYS` from the Landlock ABI probe permits automatic fallback to seccomp alone.
The daemon reports this mode in `ready.seccompOnly` and the supervisor logs a warning.
Exit codes: 0 after the backend
closes the socket or a drain completes, 64 usage, 65 protocol desync, 66 snapshot integrity, 70 an
execution ignored termination (its handle is reported in a `fatal` frame first), 71 confinement.

Each lane has its own worker pool; background workers run at lower priority. Runs wait for a CPU-active
slot (released while an isolate waits on host calls or timers) and for a memory reservation of their
heap, external-memory, and run-frame bytes, sized so that admitted runs always fit. Every run builds a fresh isolate, but workers share
V8 code caches keyed by the verified module SHA-256: 16 MiB per sidecar, least recently used evicted
first. A module compiled without a cache, or whose cache V8 rejects, stores the cache V8 produces
right after compilation, so it covers eagerly compiled functions only. After `--max-executions`
runs or when RSS reaches `--max-rss`, the sidecar sends `draining`, rejects new runs, finishes
admitted ones, and exits.

### Linux syscall policy

Linux x86_64 and aarch64 use a default-deny seccomp allowlist. Unlisted numbers, rejected arguments,
and the x86_64 x32 ABI return `EPERM`; a mismatched architecture terminates the process. Newly
encountered syscalls are denied without a denylist update. The filter is inherited by every worker.

| Allowed syscalls                                                                      | Runtime requirement                                                                                            |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `read`, `write`, `close`, `pread64`, `recvfrom`, `sendto`                             | Descriptor I/O, framed protocol traffic, diagnostics, and RSS reads from the descriptor opened before lockdown |
| `brk`, `mmap`, `mprotect`, `mremap`, `munmap`, `madvise`                              | Rust/glibc allocation, V8 heaps and JIT pages, thread stacks, reclamation, and isolate disposal                |
| `futex`, `set_robust_list`, `rseq`                                                    | Thread synchronization and glibc thread registration                                                           |
| `clock_gettime`, `clock_nanosleep`                                                    | Worker CPU clocks, deadlines, timers, and watchdog sleeps                                                      |
| `getpid`, `gettid`, `getrandom`                                                       | Process/thread identity, OS-backed entropy, and per-isolate reseeding                                          |
| `rt_sigaction`, `rt_sigprocmask`, `rt_sigreturn`, `sigaltstack`, `exit`, `exit_group` | Signal handling, thread startup/disposal, crash handling, and process termination                              |
| `sched_getaffinity`, `sched_getparam`, `sched_getscheduler`                           | Pool sizing and glibc thread attributes                                                                        |
| `epoll_ctl`; x86_64 `epoll_wait`; aarch64 `epoll_pwait`                               | Tokio/Mio reactors for both execution lanes and per-isolate event loops                                        |
| x86_64 `pkey_alloc`, `pkey_mprotect`, `uname`                                         | V8's existing protection-key/JIT mapping support and platform detection                                        |

The remaining allowed operations have argument restrictions:

- `clone` flags must equal `CLONE_VM | CLONE_FS | CLONE_FILES | CLONE_SIGHAND | CLONE_THREAD |
CLONE_SYSVSEM | CLONE_SETTLS | CLONE_PARENT_SETTID | CLONE_CHILD_CLEARTID` across the full 64-bit
  argument. This is the glibc pthread path used by Rust, Tokio, and V8. Missing sharing flags, exit
  signals, namespace flags, `CLONE_PARENT`, `CLONE_VFORK`, and extra high bits are rejected.
- `clone3` always returns `ENOSYS`, so glibc retries with the restricted `clone`. Its errno filter is
  installed first; the allowlist then passes only this already-denied syscall through to that filter.
  This keeps the errno effective under Docker's default outer filter without permitting `clone3`
  execution or allowing another seccomp installation after lockdown.
- `socketpair` permits only `AF_UNIX`, `SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK`, protocol 0.
  These are internal runtime pairs; socket creation, connection, binding, and listening are denied.
- `epoll_create1` requires `EPOLL_CLOEXEC`; `eventfd2` requires initial value 0 and
  `EFD_CLOEXEC | EFD_NONBLOCK`; `fcntl` permits only `F_DUPFD_CLOEXEC`.
- Seccomp denies all file opens, including `openat`. Startup verifies that opening `/` returns
  `EACCES` immediately after applying Landlock and `EPERM` after applying seccomp in either mode.
- `prctl` permits only `PR_SET_NAME` for worker names; changing dumpability, privilege settings, or
  VMA annotations is denied. `setpriority` permits only `PRIO_PROCESS` with nice value 10 for the
  background lane. `tgkill` permits only this sidecar's process ID for crash termination.

Trace presence alone does not grant access: optional VMA naming and executable-path lookups remain denied.

This tightens OS confinement. Source-built V8, its memory-corruption sandbox, pointer compression, and
allocator replacement are not used; the syscall policy does not prevent every V8 exploit. An isolate
escape reaches only the runs sharing its sidecar: one owner's runs for user trust, and trusted
system code serving every user for system trust.

## Launcher

On Linux the backend never runs `ryot-sandboxd` directly. The root-owned setuid
`ryot-sandbox-launcher` accepts only the UID-1001 backend with one connected socket on descriptor 3,
clears the environment and other descriptors, sets `oom_score_adj` 1000, drops to UID/GID 1002, and
executes the fixed installed sidecar and snapshots. `ryot-sandbox-launcher terminate <pid>` kills
only a direct child of the caller that matches its root-owned launch attestation, through a pidfd.

`native/provision.sh <launcher> <sidecar> <snapshots>` installs the release artifacts at the fixed paths and
creates the 1001/1002 accounts; the release image runs it as root, and `infrastructure/images/run.sh --sandbox`
runs it against the checkout's build before tests (see [`infrastructure/images`](../../infrastructure/images/README.md)).
`test:launcher` runs the launcher suite against the installed launcher, which must run as root under
Docker's default seccomp profile and capabilities, without extra `docker run` flags: `bash
infrastructure/images/run.sh --sandbox --root bun run --cwd kernel/sandbox test:launcher`. The root-only launcher tests are `#[ignore]`d, so plain `cargo test`
skips them.

## Protocol

Frames are a 4-byte big-endian length and a JSON payload of at most 256 KiB. The schema source of
truth is `src/protocol/messages.ts`; messages larger
than 64 KiB travel as base64 `part` frames, and the sidecar writes one part per execution in turn.
The sidecar stops reading while a lane queue is full, so the backend must keep each lane's
outstanding runs within its threads plus queue: a blocked reader also holds back host results.

A run frame's input is the trusted runner's invocation, in one of two modes. A `definition`
invocation runs the module's default-export definition with the context, journal, filesystem hints
and the host functions the backend bound for it. A `declaration` invocation carries only the
execution ID and compiled format: the runner imports the module with code generation disabled and
ambient time and randomness failing (`Date.now()` included), gives approved dependencies a fixed
clock and random seed so a source always declares the same manifest, binds no host API and no
filesystem, and returns what `declarationFragment` from `@ryot-io/plugin-backend-sdk/declaration`
reads from the default export: the authored manifest or a definition's contribution to it, as plain
JSON. `SandboxRunInput.mode` selects it; the executor runs declarations only for a `plugin-build`
subject and that subject only as declarations.

`bun run protocol:fixtures` regenerates `protocol-fixtures/` from the schema; `check` fails when they
are stale, and both the Rust and TypeScript tests decode and re-encode every fixture.

## Build

`bun turbo build --filter=@ryot-io/sandbox` runs `tooling/runtime.ts`, which bundles the trusted
guest runner from `src/guest`, `src/protocol` and the declaration extractor, and the runtime modules,
into `native/payload/`. Host tier selection and the generated snapshot module order share the
membership in `src/host/snapshot-tier.ts`. The crate's build script builds the `core`, `data`, and
`full` snapshots from that payload, checks the registered
ops against `native/ops.inventory`, and writes the digest manifest. The isolate surface is `native/js/bootstrap.js`,
plus `native/js/full.js` on the `full` tier.

The language catalog is a shared `data` runtime module. Scripts use the neutral Plugin Kit
import; the registry and host tier selection route it to snapshots containing that module.
