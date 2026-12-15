# Agent tools

`AgentToolsService` serves the fixed agent tool surface shared by Ryo and MCP. Plugins never
contribute provider functions; they contribute capabilities that agents discover with `search` and
call from `execute`. Tool names, input schemas, descriptions and hints are constants in
`@ryot-io/contract/schema/agent-tool`; every name satisfies the strictest provider function-name
rules.

| Tool              | Approval   | Behavior                                                                       |
| ----------------- | ---------- | ------------------------------------------------------------------------------ |
| `search`          | none       | Lists namespaces, or ranks capabilities at `names`, `summary` or `full` detail |
| `execute`         | per write  | Runs model-written TypeScript against the user's capabilities                  |
| `read_docs`       | none       | Lists documentation topics or reads one page of a topic                        |
| `plugin_read`     | none       | Lists drafts and installed system plugins, summarizes one, or reads a file     |
| `plugin_create`   | none       | Creates a private plugin from a template and builds it                         |
| `plugin_write`    | none       | Creates or replaces plugin draft files and builds the draft                    |
| `plugin_edit`     | none       | Applies text edits to a plugin draft and builds it                             |
| `plugin_try`      | none       | Dry-runs one operation or query of a plugin draft's build without writing      |
| `plugin_activate` | activation | Activates a plugin draft's build, or leaves it waiting for approval in Ryot    |
| `plugin_export`   | none       | Returns a short-lived link that downloads a private plugin's source archive    |
| `plugin_capture`  | none       | Returns the latest capture of a plugin draft's preview as JSON and an image    |

Drafts stay private until activated, so they need no approval; activating needs approval only for
`confirm` write access, when the build grows the plugin's authority or changes stored data. Demo
credentials and `none` write access do not see tools that write directly (`plugin_create`,
`plugin_write`, `plugin_edit`, `plugin_activate`), nor `plugin_try`, whose dry runs still make outbound HTTP calls. `agentToolHints` derives transport hints from write access: `none`
marks every tool read-only, and only `unattended` keeps destructive hints, because the server
confirms writes for `confirm`. Credentials are resolved at each service call:
`list`/`call` authenticate request headers with the transport's OAuth resource, and
`listTrusted`/`validateTrusted`/`callTrusted` reload the persisted account for durable assistant
turns. Results use the shared bounded `AgentToolResult` envelope from
`@ryot-io/contract/schema/tool-result`; `truncateJsonResult` in `platform/tool-result.ts` bounds
the UTF-8 serialization of the whole envelope (default 65,536 bytes, minimum 64). An outcome may also
carry a message part, which Ryo persists beside the result, and an image, which MCP returns as an
image block.

## Capability catalog

`CapabilityCatalog` assembles the per-user catalog from:

- Kernel capabilities owned by `KernelCapabilities`: `data.describe`, inline `query`,
  `collections.list`, `collections.members` and `saved-views.{list,get,create,update,delete}`. Each is declared once with an Effect Schema input
  that both validates calls and produces its JSON Schema. `data.describe` takes the same discovery
  input as `search` and ranks the same way (`discovery.ts`) over the plugin-readable RyotQL tables
  (`kernel:tables/<name>`) and the user's entity and relationship schemas
  (`<owner>:entities/<slug>`, `<owner>:relationships/<slug>`).
- Plugin `auth: "user"` operations with an available operation script, from one executable catalog
  snapshot.
- Declared queries of effective, ready, executable installations, from persisted revision sections.

Capability IDs are `<owner>:<name>` and never rewritten: `kernel:<slug>`,
`<publisher>/<package>:operations/<slug>` and `<publisher>/<package>:queries/<name>`. Capabilities
carry the title declared by their owner, which approval screens show, and their source pins (revision, installation, configuration and content hash for operations;
revision and scope for declared queries). Operation calls go through `OperationsService` with those
pins and return `{ result, committed }` like the HTTP route: the operation's output and the IDs of
the root entity and events its returned changes committed. Operation capabilities declare that
wrapper around the operation's output schema. Document declared queries and the recipe-backed kernel reads share one input derived from their document:
typed `arguments` from its parameters and a `pages` entry for each query `@ryot-io/ryotql/paging`
reports as pageable, bounded by `MAX_PAGE_ROWS`. Computed declared queries take typed `arguments`
from their declared parameters and a `pages` entry for each query their script returns, with no
controls. Reads run with the `sandbox` page budget, so a large result returns a partial page with a cursor.
RyotQL rejections reach the model with their `invalid-query` message. Document-backed capabilities
declare the `RyotQLResponse` output schema; a computed query's output is that response with each
query's rows typed by its declared row schema, converted once per revision. A capability's `readOnly` hint comes from its kind:
declared queries and kernel reads are read-only, and every plugin operation writes. Demo credentials
see only read-only kernel capabilities and declared queries; writes are refused before dispatch.

`search` without a query or namespace lists namespaces: the kernel, then each plugin namespace
that has capabilities, with its capability and write counts and its plugin's manifest
`agentInstructions`. A ready, effective and executable plugin with instructions and no
capabilities is listed too, so this listing is the one route plugin guidance
reaches both Ryo and MCP agents. With a namespace, `search` also returns that namespace's
`instructions`. With a query or namespace, it ranks by term matches over IDs, descriptions and
input/output field names, ties broken by ID. Its `full` detail prints input and output TypeScript types from the JSON Schemas through
Effect's `Codegen` (`declarations.ts`), followed by input notes listing each field's description
and numeric, length and item bounds, which the printed types cannot carry. Declared-query results
also carry the `dependency` package reference a plugin declares to import them.

## Execute

`execute` wraps the model's function body in a generated agent script whose `ryot.call(id, input)`
overload is typed by declarations for every capability ID the code names as a string literal. The
sandbox compiler's semantic diagnostics therefore reject unknown IDs and invalid inputs before
anything runs. The wrapper adapts the Effect host call to async/await and turns call failures into
`Error`s whose messages the code can inspect. A capability failure reaches the script and the model
as `MessageRegistry.errorForModel` text: message reasons render in English, coded reasons and
diagnostics pass through as JSON.

`prepareAgentExecution` (`execution.ts`) compiles the code into the payload of a
[script-execution workflow](../scripts/README.md#agent-scripts); code that does not compile settles
with its diagnostics, and an unavailable compiler fails the call without starting anything, so the
same request runs once it recovers. The execution ID hashes the user and the caller's idempotency key,
so a retried call finds its execution and its writes keep their idempotency keys. The key is
recorded in `IdempotencyKeys` with the source and access class, and reusing it with either changed
fails with `error.scripts.execution-key-reused`. MCP starts the workflow and waits for it; an
assistant turn runs it as a child. Its result is `{ logs, error, executionId, value }`, bounded like
every tool result. A sandbox failure is the whole stamped execution error; a failure the code threw
is its `kind` and `message`.

Each `ryot.call` is one `invokeCapability` host call, which `AgentCapabilityCallsLive` runs in the
workflow body: an activity resolves the capability, and read-only capabilities then run in a second
activity. A write follows the caller's policy, stored in the payload: `approve` (`unattended`
credentials) runs it, `decline` refuses it as read-only (`none`) or as unconfirmable (`confirm`
without a confirmation gate), and the others wait on the execution's durable deferred
`write-<host call index>`, which `awaitCompletionWithin` races against a 24-hour durable clock. A
write still undecided when the clock fires is declined as its caller's decline would decline it, in
an activity that journals the decision:

- `caller` (MCP): the execution keeps the pending write for the caller in `TransientValues` and
  notifies it. The caller, waiting on the execution, reads the write, asks its `WriteGate` and, in one
  transaction, completes the deferred through `DeferredCompletions` and removes the pending write if
  it is still that write; a gate failing with `AgentRunSuspended` ends the call while the execution
  waits. An expired write is declined and its pending entry removed; a decision arriving after that
  changes nothing. A gate failing otherwise, such as MCP's for a credential revoked while the write
  waited, refuses the write with that failure's model text. A workflow finalizer removes a write left
  pending when the execution ends.
- `assistant`: the `AgentWriteApprovals` port records the write on the turn for the user's decision,
  or answers with the decision already made, and stores each decided write's outcome. An expired
  write is recorded on the turn as the user's decline, unless the user decided it first, in which case
  their decision stands.

An approved write dispatches only if its capability still matches the current catalog, and a
declined or changed write throws inside the code. Approved plugin operations dispatch with
`writeConfirmed`, so the operation service does not refuse them for lacking `unattended` access.
Capability calls run under the trusted account with the caller's access class. Host-call
idempotency keys are `<execution>:<host call index>`, so a write retried after a crash replays
through its owner's idempotency. `approvalSubject` in `@ryot-io/contract` describes a pending write
or plugin activation for every confirmation surface.

## Drafts and documentation

The plugin tools author private plugins through `PluginDraftService` with assistant origin (see
[Drafts](../plugins/README.md#drafts)). `plugin_create` takes a template, an English name and
a package ID segment as the slug, and creates `<publisher>/<slug>`. `plugin_write` upserts UTF-8
`{ path, text }` files and `plugin_edit` applies `draft-files.ts` edits in order to the draft's file
tree: exact-text replacement (unique unless `replaceAll`), whole-file writes and deletes. Both work
at `expectedDraftRevision`; the edit receipt fingerprints the edits, not the resulting files, and an
edit that cannot apply fails with the first failing edit named.
A plugin of another publisher than the account's is read-only, and both answer
`{ pluginId, status: "publisher-mismatch", instruction }` as an ordinary result. The instruction
names the plugin's publisher, which the user can set as theirs in Settings if they are its author,
and otherwise points the model at a new plugin that depends on it.
Each then builds the new draft revision and returns `{ pluginId, draftRevision, build }`:
a built draft's staged `revisionId`, its warnings and its `changes`, the authority projection's
growth over the active revision (all of it for a plugin never activated); or a failed build's
diagnostics as an ordinary result. A successful build whose client has a screen at its root route
(a `/` route or a not-found page) also returns its `PluginDraftIdentity` as the outcome's
`plugin-preview` part. The create, draft and build steps derive the idempotency keys
`<key>:create`, `<key>:draft` and `<key>:build` from the caller's key, so a retried call replays its
draft revision and build. `plugin_read` reads through `PluginSources` (see
[Readable sources](../plugins/README.md#readable-sources)). Without a `pluginId` it lists the user's workspaces as
`plugins` and the system plugins installed for the user as `installed`, with their English names.
With one it reads the user's own workspace or an installed system plugin; anything else, including
another user's plugin, answers `plugin-not-found`. It returns the package ID, English name (for a
workspace from the built revision, else the active one), the file list with line counts and the
active revision's `api`; a workspace adds its draft and built revisions, last build, and active and
pending revisions, and its `api` flags a draft that differs from the active revision as
`draftDiffers`. With a `path` it returns one UTF-8 file's numbered lines, with the draft revision of
a workspace.

`plugin_try` takes exactly one of `operation` and `query`, a filter on one flat input object so
its JSON schema has no top-level `anyOf`. An operation runs with `input` (default `{}`) through
`OperationsService.tryDraft` (see [Dry runs](../plugins/README.md#dry-runs)). A query runs with
`arguments` and `pages` through `RyotQLService.executeForUser` as a `plugin-draft` source pinned to
the build, whose inner `plugin` source names the plugin's own declared query, document or computed,
under the `agent` page budget. A draft revision that is not the latest build fails as stale. The
result is `{ pluginId, draftRevision, status }` with an operation's `logs`, `output` and `changes`
summary or a query's `response` when it completed, or the failure `reason` when the run, its query
or its changes were refused, with the `logs` of a script that ran, so the model can repair the
draft. Every result carries `timing`, measured with `Effect.timed` on the host clock: `totalMs` for
the whole call and, for a completed query, `pageMs` for its `executeForUser` page of every named
query. A completed run records its trial
through `PluginDraftService.recordTrial` (see [Trials](../plugins/README.md#trials)).

`plugin_activate` activates the build of `{ pluginId, draftRevision }` through
`PluginDraftService.activate` under the key `<key>:activate`, answering `{ status: "active",
contentHash }` or `{ status: "pending", review, instruction }` with the changes and data impact the
user must approve in Ryot. Validation first asks `PluginDraftService.activationUntried` for the
build's untried operations and queries; while there are any, the call needs no approval, records
the answer (`answerUntried`) and answers `{ status: "untried", untried, instruction }`, naming each
as `{ kind, name }`, for Ryo and MCP alike. Only a later call for that draft revision with
`acknowledgeUntried: true` goes past them. For `confirm` write access, validation then reviews the
build (`PluginDraftService.review`, whose `untried` count the user sees), and the call requires
approval when that review needs it. Ryo is
an approval channel: `validateTrusted` returns the review, the turn records it on the call, and
`callTrusted` passes the user's approved review as `approvedActivation`. A review the approval no
longer covers, or a review that needs approval after a call recorded without one (such as a
`plugin_try` in the same round that cleared the untried answer), answers
`{ status: "changed", instruction }` so the model calls again. A caller with a write gate approves
through `WriteGate.authorizeActivation(review)`: a `confirm` call whose review needs approval and
that has no gate is refused like any confirmed write, a declined review is refused as declined, and
an accepted one activates with that review approved (MCP elicitation, see the
[MCP README](../mcp/README.md)). `unattended` credentials are not an approval channel, so growth
leaves the build pending with a notification.

`plugin_export` exports a revision of the user's private plugin through `PluginSources.exportUrl`
(see [Export](../plugins/README.md#export)): the active revision, or with `draftRevision` the
workspace's build when it is the build of the current draft revision. It answers
`{ packageId, contentHash, fileName, url, expiresAt }`, where `url` is the absolute download URL
under `FRONTEND_URL` and `/api`, valid for `PLUGIN_EXPORT_TICKET_TTL`. An inactive plugin without
`draftRevision`, or a draft revision that is stale or whose build failed, answers
`{ pluginId, status, instruction }` (with the current `draftRevision` for drafts) as an ordinary
result. It reveals nothing `plugin_read` does not, so every credential sees it.

`plugin_capture` reads `{ pluginId, layout? }` through `PluginDraftService.latestCapture`, under
the Pro requirement captures have: the user's newest capture of the workspace's preview in `layout`,
or in either layout without one. It answers `{ layout, draftRevision, currentDraftRevision,
capturedAt, width, height, stale }`, where `stale` is true when the draft moved past the captured
draft revision, with the JPEG as the outcome's image and a `preview-capture` part naming the capture.
Without a capture it fails with `capture-missing`, which tells the model to ask the person to capture
the preview in Ryot. Captures exist only once a person captures a preview, so the tool never opens
one itself.

`AgentDocs` serves the `execute` topic and a `plugins/<slug>` topic for each page of the docs site's
plugin authoring guide and reference (`plugins/reference` for the reference index), then the client
SDK topics generated by `@ryot-io/plugin-build/client/sdk-reference` (a `client-sdk` topic with
the supported imports, and one topic per supported import). `AgentGuidance` holds the shared
guidance every agent receives: Ryo's system prompt and MCP's `instructions` both carry it.
`tooling/agent-docs.ts` builds both from the docs site's `agents` pages, whose index is the guidance
and whose other pages are topics, and its plugin pages. It flattens them to Markdown: it heads each
topic with its title and description, drops imports, unwraps Starlight `Steps` and `FileTree`, turns
asides into block quotes and points links at other agent and plugin pages to their topics, and
refuses any other component. The kernel build writes them to the ignored `sdk-reference.generated.ts`,
`agent-docs.generated.ts` and `agent-guidance.generated.ts`, so every server serves the same text
without loading the compiler or the docs. Tool descriptions state only what each tool does; workflow
advice lives in the guidance, and only results whose status needs a specific next step carry an
`instruction`.
`read_docs` splits topics into line-aligned pages that fit the default result budget.

## Reviewing application changes

Navigation, personal tracker design and customization each keep one current preview
fingerprint per account and author. Previewing changes no application data. Writing
compares the saved fingerprint and reconstructs the proposal under the account write
lock. A changed definition, target, author or application revision requires another
preview. A confirmed retry uses the original submission receipt. The draft table
contains neither answers nor executable code.

Ryo sends revision feedback together with a decline. The decision and the message
for the running turn commit together. A replacement requires its own approval. MCP
form requests for application changes include a digest of the capability and input
in the request key. A client can decline and request a new preview. Unattended keys
still follow the configured write policy.

Question discovery returns scopes and action options. Adding questions appends to
the owner's definition without returning the previous fields. A form change must
supply the active field definitions exactly. Every application write returns its
change. `application.revert` undoes it only while it is the latest change to its app and
the agent authored it; the server checks the description so the approval shows what is
undone. Undoing a question addition retires the questions and retains their answers.
