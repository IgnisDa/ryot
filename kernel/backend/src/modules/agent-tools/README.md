# Agent tools

`AgentToolsService` serves the fixed agent tool surface shared by Ryo and MCP. Plugins never
contribute provider functions; they contribute capabilities that agents discover with `search` and
call from `execute`. Tool names, input schemas, descriptions and hints are constants in
`@ryot-app/contract/schema/agent-tool`; every name satisfies the strictest provider function-name
rules.

| Tool           | Approval  | Behavior                                                                       |
| -------------- | --------- | ------------------------------------------------------------------------------ |
| `search`       | none      | Lists namespaces, or ranks capabilities at `names`, `summary` or `full` detail |
| `execute`      | per write | Runs model-written TypeScript against the user's capabilities                  |
| `read_docs`    | none      | Lists documentation topics or reads one page of a topic                        |
| `page_read`    | none      | Summarizes a page draft or reads one draft file as numbered lines              |
| `page_edit`    | none      | Applies text edits to a page draft and compiles it                             |
| `page_write`   | none      | Creates or replaces a private page draft and compiles it                       |
| `page_publish` | call      | Publishes a compiled draft revision                                            |

Drafts stay private until published, so only publishing needs call approval, and only for `confirm`
write access. Demo credentials and `none` write access do not see tools that write directly
(`page_edit`, `page_write`, `page_publish`). `agentToolHints` derives transport hints from write access: `none`
marks every tool read-only, and only `unattended` keeps destructive hints, because the server
confirms writes for `confirm`. Credentials are resolved at each service call:
`list`/`call` authenticate request headers with the transport's OAuth resource, and
`listTrusted`/`validateTrusted`/`callTrusted` reload the persisted account for durable assistant
turns. Results use the shared bounded `AgentToolResult` envelope from
`@ryot-app/contract/schema/tool-result`; `truncateJsonResult` in `platform/tool-result.ts` bounds
the UTF-8 serialization of the whole envelope (default 65,536 bytes, minimum 64).

## Capability catalog

`CapabilityCatalog` assembles the per-user catalog from:

- Kernel capabilities owned by `KernelCapabilities`: `data.describe`, inline `query`,
  `collections.list`, `collections.members`, `pages.list`, `pages.get`, `pages.delete` and
  `saved-views.{list,get,create,update,delete}`. Each is declared once with an Effect Schema input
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
wrapper around the operation's output schema. Declared queries and the recipe-backed kernel reads share one input derived from their document:
typed `arguments` from its parameters and a `pages` entry for each query `@ryot-app/ryotql/paging`
reports as pageable, bounded by its declared maximum and at most 100 rows. Requests are clamped to
the same bound, and fail with an instructive error when the result exceeds the execution byte cap.
RyotQL rejections reach the model with their `invalid-query` message. RyotQL-backed capabilities
declare the `RyotQLResponse` output schema. Demo credentials see only read-only kernel capabilities, declared queries and
system operations whose `demoAccess` is `allowed`; writes are refused before dispatch.

`search` ranks by term matches over IDs, descriptions and input/output field names, ties broken by
ID. Its `full` detail prints input and output TypeScript types from the JSON Schemas through
`SchemaRepresentation` (`declarations.ts`), followed by input notes listing each field's description
and numeric, length and item bounds, which the printed types cannot carry. Declared-query results
also carry the `dependency` package reference a page declares to import them.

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
through its owner's idempotency. `approvalSubject` in `@ryot-app/contract` describes a pending tool
call or write for every confirmation surface.

## Pages and documentation

`page_write` creates a draft from `name`, `slug` and `definition`, or replaces one from `pageId`,
`expectedDraftRevision` and `definition`, then compiles it. Its definition takes each file as UTF-8
`{ path, text }`, which the contract decodes to the stored base64 file. Success returns the draft
build identity as both the result and the outcome's `preview`; build and definition failures return
the draft identity with the typed failure reason as an ordinary result. Its draft and compile steps derive their idempotency keys from
the caller's key. Assistant edits use assistant origin and clear page write access.

`page_read` returns a draft's metadata, definition fields and file list with line counts, or one
UTF-8 file's numbered lines by offset and limit. `page_edit` applies `page-files.ts` edits in order
to the locked draft through `PageAuthoringService.editDraft`: exact-text replacement (unique unless
`replaceAll`), whole-file writes and deletes, plus optional `entry`, `queries`,
`pluginDependencies` and `pluginQueries` replacements. Its receipt fingerprints the edit request,
not the resulting definition, so a retried call replays the original revision. It then compiles
and reports like `page_write`; an edit that cannot apply fails with the first failing edit named.

`AgentDocs` serves an `execute` guide plus the page SDK topics generated by
`@ryot-app/plugin-client-compiler/sdk-reference`: a `pages` authoring topic and one topic per
supported import. The kernel build writes those topics to the ignored
`sdk-reference.generated.ts`, so every server serves the same topics without loading the compiler.
`read_docs` splits topics into line-aligned pages that fit the default result budget.
