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

### What happened before this change

Nothing rebuilt a page. The "exact-version miss may trigger a fresh compile" guess was wrong: the
exact comparison in `clientArtifactMatches` only detects a conflicting second write of one immutable
hash, and since the hash covers the versions it never causes a compile. Per case, when a release
changes `CLIENT_ARTIFACT_FORMAT`, `CLIENT_API_VERSION`, `CLIENT_COMPILER_VERSION` or
`CLIENT_BRIDGE_PROTOCOL_VERSION`:

- **Pages** (saved views, plugin-route home views and draft previews): preparation reads artifact
  metadata through `ClientArtifactStore.describe`, which returns the stored columns without decoding
  them, and checks only the declaration hash. The composition identity is stamped with the running
  constants and the current image runtime, so the old page module is composed with the new runtime;
  the bridge handshake passes (runtime and host match) and the module loads its SDK imports from the
  current runtime through the import map. It works while the current runtime still provides what the
  old module imports (additive SDK changes) and breaks at load or run time otherwise (a compiler that
  emits different imports or module shapes, a breaking SDK change). The owner is not told; only
  publishing again fixes it.
- **Live publications** resolve the current published page through the same `pageGraph`, so they
  behave exactly like the page. The kernel publication renderer is image-built and always current.
- **Snapshot publications** re-materialize their captured composition: captured versions, runtime
  artifact and entries, kernel renderer, page and system plugin artifacts. The frozen SDK runtime then
  meets the current host bridge. `PluginBridgeInit` and `PluginBridgeReady` carry all four versions as
  literals on both sides, so any version change fails the handshake and the visitor sees the frame's
  failure state. Independently, every host message, the init's page context and the composition
  descriptor are decoded with `strictStruct` and closed unions, so even an additive bridge change
  within a major (a new field on a host message, a new message type) fails a frozen runtime with a
  protocol error: snapshots are the only place an older SDK meets a newer host. Captured data is
  unaffected.
- **Paths that load full artifact bytes** decode with `ClientArtifact`, whose version fields are
  literals of the running constants: `ClientArtifactsRepository.loadClientArtifact` (snapshot capture
  through `ClientArtifactStore.retain`, backup export of published page artifacts and of captured
  snapshot artifacts) fails with `DbError` "Client artifact … is invalid" for an artifact built with
  other versions, and backup restore refuses such a page artifact (literal decode, and its hash is
  recomputed with the running versions).

### Decisions

- **One mechanism: a rebuild job queued at every start.** `PageArtifactRebuildDispatcherLive` queues
  one keyed `page-artifact-rebuild` job at boot (one insert), and its handler calls
  `PageAuthoringService.rebuildStaleArtifacts`. Compatibility only changes with the server release,
  which only changes with a restart (phase 01's boot-sweep reasoning), so there is nothing to check on
  each read. Doing it at start rather than lazily on preparation keeps compiles (up to 90 s each on a
  two-worker pool) out of owner and anonymous visitor requests and out of freshness checks, needs no
  in-process deduplication or failure memo, keeps preparation free of compiler and write
  responsibilities, and also covers pages nobody opens. The job queue supplies crash-safe retries and
  runs one rebuild at a time, leaving a compiler worker for interactive compiles. Capture and backup
  export do not depend on the job having finished (see the next decisions): a page it has not reached
  yet, or could not rebuild, still has an artifact recorded with other versions.
- **What "built by an incompatible compiler" means:** any of the four recorded versions differs from
  the running constants, the same exact rule the handshake applies. `isCurrentServerArtifact` in
  `@ryot-io/plugin-client-contract` states it next to the versions; the `listWithStaleArtifacts` query
  in `PageAuthoringRepository` applies the same constants in SQL, pages by ID and returns, per page,
  the stored draft and published artifact hashes that fail it. An artifact row is immutable, so a
  stale hash stays stale. Pages of an account whose `retiringAt` is set are not listed: admission
  refuses writes for them, and a retirement that failed leaves the stamp in place. The constants stay unchanged; the client compiler README now says to bump
  the matching one when output, the SDK runtime or the bridge stops accepting earlier builds.
- **Rebuild from stored source, swap only the artifact.** Each stale stage (published, and the
  compiled draft) is compiled from its own stored definition outside a transaction. The commit uses
  the ordinary page write fences (shared ingestion fence, account write lock, admission) and the page
  row lock, and replaces a stage's artifact hash only when that stage's artifact hash and definition
  hash are still the ones it compiled from, so a publish, compile or draft edit made meanwhile wins.
  Definitions, revisions, definition hashes, `draftCompiledRevision`, write grants, authority revision
  and `updatedAt` are untouched; the new artifact has a new hash because the versions are part of it.
  Dependencies and queries are not re-validated: the definition did not change and compiling does not
  read dependencies. A compiled draft with the same old artifact and the same code (entry, files,
  plugin dependencies) reuses the published build.
- **Clients pick the change up through existing staleness.** Until the job reaches a page it serves
  its previous artifact, as before. The page identity includes the artifact hash, so freshness
  checks and document requests report the old identity stale and open pages prepare again; live
  publication documents answer `publication-document-stale` the same way. An editor holding the old
  compiled draft identity sees the existing "Preview unavailable" path and compiles again.
- **Failures stay with their page (review blocker).** Any failure or defect while rebuilding one page
  is logged with its page ID and the job moves on, so one page can never stop the pages after it:
  source that no longer compiles keeps its previous artifact until the next start, and a compile that
  times out or kills its worker (`CompilerWorkerUnavailable`, which a slow page can cause on purpose)
  affects only that page. If any page met an unavailable compiler, the job fails once after the whole
  pass, so the queue retries it with backoff; rebuilt pages are not listed again, so a retry only
  revisits the pages still stale. No user-facing text was added; whether to tell an owner that a page
  could not be rebuilt is an open product question.
- **Stored versions are data, not a decoding requirement.** `ClientRuntimeArtifactMetadata` (and so
  `PageClientArtifactMetadata`, `ClientArtifact` and the backup archive schemas built on them) now
  decode `format`, `apiVersion`, `compilerVersion` and `bridgeVersion` as integers instead of literals
  of the running constants; only the bridge handshake and composition metadata keep the literals.
  `pageClientArtifactMetadata` takes the versions to hash with, defaulting to the running ones, so a
  recorded artifact's hash is verified with the versions it records. `loadClientArtifact` therefore
  loads any stored page, kernel or runtime artifact, and backup export of an account with an outdated
  page or a snapshot no longer fails.
- **Capture refuses outdated page code with a typed failure.** Snapshot capture must not freeze code
  the job has not rebuilt yet (or could not rebuild). `ClientArtifactStore.retain`, used only by
  capture, fails with `ClientArtifactOutdated { hash }` for a stored server artifact recorded with
  other versions, and `PublicationRuntime.capture` maps it to the new `page-needs-update` readiness
  reason, shown to the owner as "This page needs updating to work with this version of Ryot." The
  same reason applies while the job has not reached the page yet; that window is short and the
  explanation stays true (republishing after the job works).
- **Restore keeps recorded versions and reuses the job.** Backup restore validates an archived page
  artifact against the versions it records and persists it unchanged; if any restored published page
  artifact is not current, the restore transaction queues the same keyed `page-artifact-rebuild` job
  (`queuePageArtifactRebuild` in `pages/authoring/rebuild-queue.ts`), which rebuilds it from its
  restored source like any other page. There is no second recompile path, and restore still never
  invokes the compiler. Captured snapshot artifacts are restored unchanged, like any frozen snapshot.
- **A compiled draft published from before a restart.** `publishCompiledDraft` can publish a draft
  artifact the job has not reached, or could not rebuild. When the artifact it publishes is not
  current it queues the rebuild job in the same transaction, so the published page does not wait for
  the next start.
- **Snapshots needed a product decision (now made).** Their code can be rebuilt technically: the
  captured page definition is the page's source and was captured together with its query document and
  results, so recompiling it and composing it with the current runtime keeps the frozen data
  meaningful, and system plugin artifacts carry no versions and run on any same-major runtime. But
  every way of keeping a snapshot working changes something an owner or visitor sees: a rebuilt
  snapshot no longer "stays exactly as it is" (the sharing docs' promise), a kernel publication
  snapshot would run the current kernel renderer over data shaped for the captured one, and across a
  major some captured sources will not compile, so some snapshots can only be refreshed by their
  owner. Options for the coordinator:
  1. **Keep snapshots fully frozen and make frozen runtimes forward tolerant within a major:** the SDK
     ignores unknown fields and message types from the host (and the bootstrap ignores unknown
     descriptor fields), so a snapshot captured on 11.x keeps working on every later 11.y. Across a
     major, a snapshot stops working and needs a defined experience: visitors see a "needs
     refreshing" state instead of a broken frame, and the owner is told (for example on the sharing
     list) to refresh it.
  2. **Rebase snapshots onto the current runtime:** at visit or once at start, keep the captured
     data, document, arguments and system plugin artifacts, recompile the captured page source and use
     the current runtime and kernel renderer. Snapshots keep working across releases and majors when
     the source still compiles, but their look follows the current release; failures still need
     option 1's experience.
  3. **Refresh snapshots automatically after an upgrade:** recapture data with current code. Keeps
     them working but breaks the frozen-data promise; not recommended.

  Recommendation: option 1, because it keeps the promise snapshots make and costs one SDK protocol
  rule, plus the cross-major "needs refreshing" state for visitors and owners (copy to be decided).
  The user chose option 1 with an owner notice; implemented as follows.

- **Frozen runtimes tolerate additions within a major, on the one receive path.** `strictStruct`
  rejects excess properties unless the decoder explicitly passes `onExcessProperty: "ignore"`, which
  nothing else in the repository does, so every existing strict decode is unchanged and tolerance is
  opt-in at a single call. The SDK's `decodeFromHost` (`src/bridge/receive.ts`) applies it to
  everything the runtime receives from the host: init, host messages and the capability results they
  carry, and the embedded composition metadata and descriptor; the session ignores host messages whose
  `type` is not one of the known host message types (derived from the `PluginBridgeHostMessage` union).
  Fields the runtime knows are still validated, so a malformed known field still fails the session,
  and the four client versions remain literals in init and ready. This is the path every plugin and
  page iframe uses, not a snapshot-only one; the kernel host and the server keep decoding strictly.
  The alternatives were rejected: rewriting schema ASTs into lenient copies relies on node internals,
  and making the bridge schemas themselves lenient would also loosen the kernel's decoding of server
  responses that share them (page context, descriptor). A new variant of an existing union is not
  additive for older runtimes; the contract README says so. This must ship in 11.0 because a snapshot
  keeps the runtime it was captured with.
- **Across a major, the server decides once that a snapshot needs refreshing.** A snapshot whose
  captured composition records client versions other than the running ones (the handshake would
  fail) is refused in `PublicationRuntime.resolve`, the single place visits, documents and owner
  status resolve a publication, with the new `snapshot-needs-refresh` readiness reason (also a
  visitor `PublicationUnavailable` code). Visitors see "This shared page needs to be refreshed by its
  owner." instead of a frame; the owner's status line under Settings → Shared pages reads "Needs
  attention: refresh it so visitors can open it" next to the existing Refresh action, and refreshing
  captures it again with current code.
- **Owners see pages the rebuild could not fix.** The page catalog gains a computed boolean
  `needsUpdate` (`pageNeedsUpdate` in `pages/authoring/rebuild-queue.ts`, read by `pagesRecipe` and
  `pageRecipe`): the published or compiled draft artifact is outdated and no `page-artifact-rebuild`
  job is queued or running. Using the job queue's own state avoids a new column and never flashes the
  notice while the startup (or post-restore) rebuild is pending; after a pass, a page still outdated is
  exactly one whose source no longer compiles (or whose account is being retired). The outdated-artifact
  test is one SQL helper (`isOutdatedArtifact` in `pages/bundles/outdated.ts`) shared with the
  rebuild listing. Settings → Pages shows a "Needs updating" badge in the list and, on the page, "This
  page needs updating to work with this version of Ryot. Compile the draft to see what to fix, then
  publish it again." If the job failed for good (compiler down through every attempt), pages it did
  not reach also show the notice until the next start; compiling and publishing fixes them either way.
- **Copy.** Eight new kernel messages in all seven locales; docs updated in
  `concepts/sharing.mdx` (snapshots stay as shared within a major and need refreshing after a major
  upgrade, plus the two new status explanations), `concepts/pages.mdx` and the plugin authoring
  version section.
