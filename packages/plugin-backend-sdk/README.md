# Sandbox SDK

This package exports only backend-only code; Effect, Schema, RyotQL, recipes and other
environment-neutral code come from `@ryot-io/plugin-kit`. Each
sandbox entrypoint's default export is one definition: `defineOperation` (`/operation`),
`defineQuery` (`/query`), `defineWorkflow` (`/workflow`), `defineAutomation` or
`defineAutomationPolicy` (`/automation`), `defineProvider` (`/provider`), `definePageRecognition` (`/browser`), or `defineFold` (`/folds`). Every definition declares its `slug` and
`name` itself. `defineAutomation` and `defineAutomationPolicy` take a `trigger` holding their hook's
targets, options and `inputProjection`, from which `ryot plugin build` derives the hook. A provider's
`operations` map each supported operation to a `run` typed by that operation's contract in
`providerOperationContracts`; `defineProviderOperation(operation, run)` types a `run` written in
another module. The kernel calls a provider with `{ operation, input }`.

`declarationFragment(defaultExport)` from `/declaration` is the build's view of a module: the
authored manifest, or what a definition contributes to the manifest, as plain JSON. A public
operation's schemas leave as JSON Schema documents. It binds no host API, so a build can run it
wherever the module runs. Plugin sources cannot import it.

Definitions retain the failure type returned by `run`. Declare expected plugin failures as typed
values (for example, tagged errors), and map external-library failures where they enter the script. The host methods
continue to fail with `SandboxHostError`; composing them into `run` includes that error in its
inferred failure union. No plugin-wide error schema is required.

`executeRyotqlRecipe(executeRyotql, recipe, arguments, options?)` from `core` takes the host execution function
and sends it a `PluginExecutionRequest`; the host stamps inline parameter text with the run's
plugin namespace.
Options carry request filter, sort, and pages; selected recipes include their named query. Server
binding supplies execution clock and authority. `executeRyotqlRecipe` keeps host failures in their original channel and returns
`RyotqlRecipeDecodeError` for malformed recipe responses. Cursor-paged reads whose pages are
`{ items, pageInfo }`, such as a RyotQL rows query or `listIntegrations`, read every page with
`readAllPages` from `@ryot-io/plugin-kit/ryotql`. `executionStartedAt(execution)` from `core`
answers the run's start instant and fails with `ExecutionMetadataError` when the metadata lacks one. `runSandboxTestScript` infers the
script's failure channel rather than erasing it in tests.

Workflows use the deterministic `Effect` from `@ryot-io/plugin-backend-sdk/workflow` and may not
import `Effect`, `Clock`, `Semaphore` or `SecureRandom` from `@ryot-io/plugin-kit/effect` or read the
clock through `DateTime.now`.
`defineWorkflow` accepts an optional checkpoint schema and calls `run(input, step, checkpoint, execution)`.
The checkpoint is `null` initially. `step.save(state)` ends the current bounded step; the next step
receives the saved state. Return a value to finish. Bounded workflows can omit the checkpoint schema.
Use `step.activity` to call an operation and `step.child` to call a workflow, both through typed
references from `defineOperationReference({ operationSlug, input, output })` and
`defineWorkflowReference({ workflowSlug, input, output })`. There is no workflow sleep API.

`defineOperation` takes a `run` that returns `{ output, changes? }`. For a public operation,
pass the shared `contract` and its access policy and metadata in `public`. The build reads the
slug and JSON schemas from the contract. Internal operations declare `slug`, `input` and
`output` directly for workflows, crons, and user bootstrap.

`defineQuery` declares a computed query: `title`, `description`, optional `entitlement`, a
`contract` from `defineQueryContract`, and a `run` that receives the contract's bound parameters and
the policy-safe host and returns the rows of each named query the contract declares, with no
`changes`. `ryot plugin build` lists it in the manifest's `queries` under its slug as a
`kind: "script"` entry with the parameters and each row's JSON schema, and fails when a row's JSON
schema does not convert back to a schema or the name is already an authored query.

The runtime retains a private call journal only for the unfinished step, then atomically saves its
checkpoint and discards completed step receipts. Calls within that step must remain deterministic.
Body failures retain their boundary reason and external delivery ambiguity; checkpoints do not make
an uncertain external action safe to retry. See the [authoring reference](../../apps/docs/src/content/docs/plugins/reference/execution.md#checkpoint-workflows).

## JSON endpoints

`@ryot-io/plugin-backend-sdk/http` exports `httpCallJson(host, label, method, url, options?)`,
which calls `httpCall` and decodes the body as JSON, and `decodeHttpJson(body, label)` for a
response a script inspects first. A body that is not JSON fails with `HttpJsonError`, whose message
names `label`. `httpCallJson` is an intrinsic that requires the `httpCall` capability.

## GraphQL services

`@ryot-io/plugin-backend-sdk/graphql` derives a query from its result schema, so the document, the
decoder and the TypeScript type cannot drift apart. `defineGraphqlQuery({ name, variables, result })`
takes variables declared with `graphqlVariable(type, schema)` and a `result(variable)` callback that
returns a struct of the root fields. Each struct field selects the GraphQL field of the same name,
looking through `NullOr`, arrays and encodings to the object it selects from; a union of objects is
rejected. `graphqlField(schema, { arguments, scalar })` adds arguments (literals, `graphqlEnum(value)`
and `variable(name)` references) or marks a JSON scalar whose value `schema` decodes.

`graphqlRequest(host, endpoint, query, variables)` posts the operation as an idempotent request and
decodes `data`. A response with GraphQL errors, or a failed status, fails with `GraphqlError`
carrying the status and the raw errors; a body that is not JSON, or data the result schema rejects,
fails with `GraphqlResponseError`. Host failures without a response keep their `SandboxHostError`
channel. `graphqlRequest` is an intrinsic that requires the `httpCall` capability.

`@ryot-io/plugin-backend-sdk/graphql-schema` is for tests and tooling, not sandbox scripts.
`validateGraphqlQueries(sdl, queries, { forbiddenInputFields })` validates documents against a schema
snapshot, requires each result schema to accept null wherever the service may answer it, and
rejects input fields a service forbids although its schema declares them.
`printGraphqlQuerySchema(responseBody)` turns the response to `graphqlIntrospectionRequestBody` into
the sorted, query-only SDL snapshot. `graphqlTestResponse(query, data)` and `graphqlTestRequest` from
`/testing` build typed fake responses and read the operation a request sent.

## CSV imports

`@ryot-io/plugin-backend-sdk/csv` exports `parseCsvText(text, delimiter?)`. It reads a header row,
normalizes line endings, skips empty lines, and trims cell values. Omitting the delimiter uses
Papa Parse's detection. Source-specific header aliases and field validation belong in the plugin.
The compiler bundles the helper and uses the existing Papa Parse runtime import.
`csvRecordEnds(bytes, eof)` finds complete records in a byte window, honoring quoted newlines.
`zonedWallClockToUtc(wallClock, timeZone)` from `imports` converts a source's local
`YYYY-MM-DD[THH:mm[:ss]]` time to UTC, answering `Option.none()` for an invalid date or a time the
zone skips; a repeated time resolves to its earlier instant.

## Import sources

`@ryot-io/plugin-backend-sdk/import-source` reads an uploaded source one page at a time.
`importSourceBytes({ key, length, entry?, gzip? })` reads an upload, a ZIP entry or a gzip stream
in windows of decoded bytes. `csvFraming`, `jsonArrayFrames` and `xmlElementFraming(tag, root)`
find complete records in a window. `collectImportPage` reads windows after the previous page's
carried bytes until records are framed, folds each frame through the plugin's `take(frame, state)`
while the serialized records fit `pageBytes`, and returns the accepted records and state with the
bytes to carry. A `take` may `resume` to return to the same frame on the next page. A record over
`IMPORT_RECORD_MAX_BYTES`, raw or serialized, fails with `ImportPipelineError`, as does a framer's
rejection of the document. `importByteReader` is the underlying carry, offset and limit owner for
sources that frame their own records, and `frameImportBytes` gives such sources the same failures.

## Sorted-run imports

`@ryot-io/plugin-backend-sdk/imports` holds the generic pieces of a sorted-run import pipeline.
Activities write captures with `writeImportCapture`, which rejects a chunk over the kernel's
ingestion capture limit or chunks over the sandbox scratch quota before writing, and read whole
granted captures with `readImportCapture`. `importRecordSerializer(schema)` writes JSON-line
records, `importRecordReader(schema, windowBytes)` reads them back through one reused window per
capture key, and `mergeImportRecords` merges one page of the `left` and `right` captures with the
plugin's comparator. Records are bounded by `IMPORT_RECORD_MAX_BYTES`; pipeline bound failures are
`ImportPipelineError`. These helpers grant their filesystem capabilities through
`SANDBOX_SDK_INTRINSICS`.

Workflows keep sorted runs (`importSortedRunSchema`) as a binary counter with
`sortedImportRuns(runs, merge)`; `merge` receives a `SortedRunMerge` (both runs, the output
`prefix`, and every page and offset at zero) to start the plugin's merge workflow with. A merge
workflow declares `sortedRunMergeInputFields` and
`sortedRunMergeOutputSchema` and runs `mergeSortedImportRunPages(input, { merge, capture })`; the
plugin supplies both calls so the compiler records the merge activity and the kernel capture
workflow as executable dependencies. `importActivityOperation` builds a progress activity
operation.

`genericImportChunkSchema` is the write chunk the kernel applies. An item's entity references are
`genericImportEntityReferenceSchema`: an alias within the item, or `{ runKey }` naming the entity an
earlier item of the run committed under that entity intent's `runKey`. Relationship intents may
declare a `runKey` too, and a property's reference field may hold `{ runKey }`. An item's optional
`owner` names the owner of the definitions it writes, which for a plugin is the plugin itself. A
failure records its `stage`, which the kernel reports as the issue's reason, and may explain itself
with a `detail` message from the plugin's catalog; failures carry no other text. The kernel's issues, batching of event-only items and replay rules are in the plugin reference's import
writes section.

## Provider Paging

`@ryot-io/plugin-backend-sdk/provider` exports `searchPageDetails(input, totalItems)` for search
results paged by the request's `page` and `pageSize`. Related inventories paged by offset report
`offsetCoverage({ total, nextOffset })` and read the continuation back with
`decodeOffsetContinuation`, which answers `Option.none()` for a malformed or overrun offset.
`providerTestOperation("details", provider.operations.details)` from `/testing` wraps one operation's
`run` with its contract for `runSandboxTestScript`.

## Markdown Conversion

`@ryot-io/plugin-backend-sdk/markdown` exports the pure synchronous
`normalizeMarkdown(input: string, options?: { baseUrl?: string }): string`. It parses Markdown and
embedded HTML and returns restricted canonical Markdown without a final newline. It retains
paragraphs, strong and emphasized text, lists, blockquotes, hard breaks, HTTP/S links, and nested
inline `:spoiler[...]` and block `:::spoiler` directives. Relative links require `baseUrl`; unsafe or
invalid links become their label text. Directive attributes and unknown directive wrappers are
removed. Headings become strong paragraphs, tables become textual rows, code becomes literal text,
and images become alt text. Executable HTML, forms, and embedded media are removed. No raw HTML is
emitted. Normalizing canonical output again gives the same result.

`@ryot-io/plugin-backend-sdk/markdown-text` exports the dependency-free synchronous
`escapeMarkdownText(input: string): string` for literal input. It escapes punctuation and leading
whitespace, preserves blank-line paragraphs, and represents line breaks explicitly. This helper is
compiler-bundled; rich conversion uses the `markdown` runtime in the data and full snapshot tiers.
Both helpers require no host capabilities.

`@ryot-io/plugin-backend-sdk/browser` exports `definePageRecognition` for a `browser` integration
provider's `recognize` script, and the page, observation and delivery schemas its scripts decode.

## Host Surface

Ordinary scripts use `ScriptHost`; before-stage policies and query scripts use `PolicyHost`, which
exposes only the policy-safe methods. A helper type such as `Pick<ScriptHost, "httpCall">` narrows its TypeScript
surface but does not grant host access. Definitions author only identity and kind-specific fields;
capability metadata comes from the compiler.

`src/core/host-contracts.ts` owns argument/result schemas; `src/intrinsics.ts` maps non-host SDK
helpers to capabilities by canonical module/export, not import alias. Contract wire schemas own the
capability vocabulary; kernel requirements/execution-policy records must exhaustively cover changes.

Host calls only read. An operation returns `{ output, changes? }`; `changes` is a `ChangeSet`
(the `ChangeSet` type from `core`, built with `rootEntity`, `existingEntity` and `upsertedGlobalEntity`)
that the kernel commits after the run in one database transaction. Its parts and per-writer authority
are listed in the [plugin authoring reference](../../apps/docs/src/content/docs/plugins/reference/data-contracts.md#change-sets); `CHANGE_SET_LIMITS`
holds their bounds. Any validation, authority, or commit failure leaves the entire change set
unchanged. File uploads are separate.
`events.baselines` accepts up to 100 distinct entity IDs and their `eventScope` revisions. These
scalar guards do not grow with the history or inventory. Event creates/updates may retain logical
source order with `orderAfter`; an update with `orderAfter: null` restores physical creation order.
Runtime authorization is detailed in
[Script Writes](../../kernel/backend/src/modules/scripts/README.md#script-writes).

A retry of a whole operation is covered by the key its caller passes to `operations.invoke`, which replays
the original result.

Folds use `defineFold({ slug, name, subjects, events, rollups?, value, load, replay, update })` from
`@ryot-io/plugin-backend-sdk/folds`, which also exports `FoldInput`, `FoldOutput`,
`FoldSubjectInput`, `FoldResult`, `FoldEventChange`, `FoldEventImage` and `FOLD_LIMITS`. `subjects`
lists each folded entity schema with the entity properties its subjects read, `events` names the
event schemas routed to the fold, each schema qualified by its owner, and `rollups` declares its
rollup rows; `ryot plugin build` writes one manifest `folds` entry per subject. A run lists several
subjects; `defineFold` builds the run from per-subject handlers, decoding stored and absorbed values
strictly with `value`. `load` runs once per run with its
subject IDs and the decoded subjects that replay, and its result reaches every handler.
`readFoldSubjects` reads the rows of several subjects given how many each has: subjects whose rows
share a page together, and any other alone, so that no page scans another page's rows.
`foldChangeImages` splits a change list.
`foldSubjectEventPredicate` and `foldEventImageSelection` from `@ryot-io/plugin-kit/ryotql` read the events of a list of
subjects as the kernel routes them; `foldEventSubjectSelection` adds the subjects each event belongs
to and `foldSubjectRows` groups the rows by subject. See
[folds](../../kernel/backend/src/modules/derived-values/README.md).

Before-stage policies receive one batch envelope: `automation` holds shared invocation metadata and
projected entity references; `items` holds `{ itemIdentity, payload }` requests. Return
`{ items: [{ itemIdentity, decision }] }` with exactly one decision for each supplied identity.
A `reject` decision's `reason` is a `LocalMessage` from the plugin's catalog; the kernel stamps the
plugin's namespace before it reaches a caller. `decideEachPolicyItem(input, decide)` from `/automation`
decides each item in order, handing `decide` the batch's `automation` with that item's `payload`;
`setDraftProperties(resource, set)` is the `transform` decision that sets entity or event
properties.
Shared metadata is sent once, not repeated per request, so normal batches retain the sandbox input limit.

## Boundary Errors

`SandboxHostError` and `SandboxFilesystemError` carry a readable `message` and optional structured
`data`. Stable boundary codes belong in `data`: `missing-required-config`, `missing-artifact-grant`,
`unavailable-operation`, `invalid-executable-target`, `execution-limit`, `operation-rejected`,
`changes-conflict`, and `asset-forbidden`. `verifyManagedAssets(host.verifyManagedAssets, locators)` from `core` fails a forbidden asset with the
typed `ManagedAssetForbiddenError`.
Callers can branch on those codes without replacing or parsing the message. When the kernel rejects
a host call with a message reason, `data` is that stamped `Message` and `message` is its key.
`httpFailureResponse(error)` from `core` answers the response status, headers, and body of a
failed `httpCall`, or undefined when the call failed without a response.

An operation that refuses a request for a deterministic, user-correctable reason fails with
`reject(reason)` from `@ryot-io/plugin-backend-sdk/operation`, an `OperationRejectedError` whose
`reason` is a `LocalMessage`; its `data` is the local `operation-rejected` boundary reason, and the
kernel stamps the run's plugin namespace when it records the failure. It reaches the caller as an
HTTP 422 `PluginOperationRejected`; any other thrown error stays an HTTP 502
`PluginInvocationError` with `runtime-failed`. An import workflow or its activity rejects the same
way when the whole source is unusable (missing columns, an unreadable or unrecognized file); the run
fails as `input-transformation-failed` with that reason as its `detail`. Never reject from provider
scripts, which report failures through their results. Outputs are success-only: a refusal
is always this error. An operation that may find its baseline stale returns its changes with the
baselines it read (`entityUpdateTarget(entity)`, `expectedEventFields(event, editable?)`), and the
commit reports the conflict as HTTP 409 `changes-conflict`. One that already finds while reading
that its baseline is gone or no longer matches fails with `new StaleBaselineError({ conflict })`,
whose `changes-conflict` boundary reason reaches the caller as the same HTTP 409 with that
`CommitConflictCode`, instead of returning changes bound to fail.

## Assistant programs

`@ryot-io/plugin-backend-sdk/agent` exposes `defineAssistantProgram` and the `AgentHost` type for
kernel-generated assistant executions. Plugin packages cannot import it, and the assistant does not
author these definitions: the `execute` agent tool wraps model-written code in one. Assistant
programs use an empty object input and a JSON output. Their host exposes `log`, `span` and
`invokeCapability({ id, input })`; the kernel authorizes each capability call, including per-write
approval, and narrowing TypeScript types never grants capabilities. Assistant programs cannot use
HTTP, raw mutations, direct queries, filesystem or plugin-owned configuration.
