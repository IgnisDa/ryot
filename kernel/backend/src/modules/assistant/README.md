# Assistant

## Conversation persistence

`makeAssistantRepository` requires `DatabaseSession`. Services own transactions: every mutation
requires an active transaction, acquires the conversation row lock first, and never holds a lock
across model or tool execution. Account deletion cascades through conversations, turns, messages,
calls and the provider override. Account reset assembly must delete conversations and provider
settings alongside other user data.

Every message records its turn's round: the opening and delivered user messages carry the turn's
current round, a model round's message and streamed text carry that round, and a tool result carries
its call's round. Clients read the transcript through `assistantConversationRecipe`, which pages
user and assistant messages and joins each round's calls without result bodies;
`assistantToolResultRecipe` reads one call's result.

The repository exports:

- `renameConversation(userId, conversationId, title)`.
- `deleteConversation(userId, conversationId)` rejects any active (queued, running,
  awaiting-approval or awaiting-input) turn.
- `replay(userId, { conversationId?, requestId, text, captureId? })` → the turn that already took
  the request ID, or `undefined`. Request IDs are unique per user across turns and queued messages:
  a queued message replays as its active turn, and changing its text, capture or conversation fails.
- `submit(userId, { conversationId?, requestId, text, capture? })` → persisted turn, for a request ID
  `replay` did not find. The message is its text, when not empty, followed by an optional
  `preview-capture` part. Without a conversation ID it creates one titled from the message's first 60
  characters, which a capture alone leaves empty. While a turn is active, a new request is queued for
  it in `assistant_inbox` and the active turn is returned; the service starts a workflow only for a
  returned turn with the same request ID.
- `interrupt(userId, conversationId, turnId)` → `{ turn, next, awaitingDecision }`. Stops an active
  turn, gives every unfinished call the inert `{ interrupted: true }` result (tool calls also get a
  tool-result message so later prompts stay paired), and returns the calls whose approval or
  question deferreds the service must complete with a decline. Queued messages not yet delivered
  become one `next` queued turn, which the service starts.
- `transition(userId, conversationId, turnId, expectedRevision, status, failure?)` → updated turn.
  Status is `running`, `completed`, `failed` or `interrupted`. Completion and starting another model
  round require every previous call to have a result.
- `setRoundParts(userId, conversationId, turnId, round, parts)` → updated turn. Replaces the
  deterministic message of an unfinished round with its streamed reasoning, text and
  `tool-call-slot` parts, in the order the model produced them; no parts store no message and remove
  a previous one. Committed rounds are immutable.
- `recordRound(userId, conversationId, turnId, expectedRevision, calls)` → updated turn. Stores the
  completed model round's tool calls with immutable arguments and puts each into its slot in the
  round's message, so the message keeps stream order; calls without a slot follow. Slots of a round
  that never completed stay, and prompts, transcripts and restores skip them. Approval-requiring
  calls pause the turn in `awaiting-approval`, and otherwise `question` calls pause it in
  `awaiting-input`.
- `recordCapabilityCall(userId, conversationId, turnId, expectedRevision, call)` → updated turn.
  Stores an approval-requiring capability write requested by an unfinished `execute` call, with the
  pinned capability, and pauses the turn. Recording the same call ID again is a no-op.
- `settleCapabilityCall(userId, conversationId, turnId, expectedRevision, toolCallId, result)` →
  updated turn. Stores a decided capability write's outcome without appending a message.
- `decide(userId, { conversationId, turnId, toolCallId, expectedRevision, decision })` → updated
  call. Here `expectedRevision` fences the **call**, not the turn. The same decision replays; a
  competing decision fails. Persisting a decision also advances the turn revision.
- `answer(userId, { conversationId, turnId, toolCallId, answers })` stores one answer per question as
  an unanswered `question` call's result while the turn awaits input. The same answers replay;
  different ones fail with `decision-conflict`, and a wrong count with `answer-invalid`.
- `recordResult(userId, conversationId, turnId, expectedRevision, toolCallId, result, parts?, output?)`
  → updated turn. Requires a recorded decision for approval-requiring calls. The service supplies the
  declined result without dispatching the tool. The result uses the shared `AgentToolResult`
  envelope; a `retained` result must come with its full `output`, stored in `assistant_tool_output`
  under the result's `outputId` in the same transaction. Capability writes of that call still without
  a result are marked not executed.
- `readOutput(userId, conversationId, outputId)` → stored output text or `null`.
- `deliverInbox(userId, conversationId, turnId, expectedRevision)` appends the turn's queued messages
  as user messages in arrival order and marks them delivered.
- `complete(userId, conversationId, turnId, expectedRevision)` → turn with `completed`. It completes
  the turn only when no queued message waits for it, so a message arriving during the final round is
  delivered by another round instead of being dropped.
- `appendTurnMessage(userId, conversationId, turnId, expectedRevision, { id, role, parts })` appends a
  message once per ID, for compaction summaries and continuation instructions.
- `recordUsage(userId, usage)` stores one provider request's reported usage in `assistant_usage`:
  its turn, round, purpose (`round` for a model round, `summary` for a compaction request), model,
  total input tokens, and the cache read, cache write, output and reasoning tokens the provider
  reports. A round also stores its prompt's characters and images.
- `loadTurn(userId, turnId)` → `{ turn, messages, calls, measurement } | null`. Messages contain the
  entire conversation in sequence order; calls contain this turn's pinned calls in round/position
  order; `measurement` is the conversation's newest `round` usage, as text tokens and characters.
- `recoverableTurns` (an Effect) → active rows for trusted workflow recovery.

Turn mutations fence the expected turn revision. A revision conflict means reload persisted state;
never dispatch a tool based on an uncommitted decision. Provider runtime persistence is owned by its
separate repository; `assistantProvider.encryptedApiKey` stores the existing `SubkeyCiphertext`
envelope, and provider rows have no RyotQL catalog binding. The loop must use stable call-based
idempotency keys for external side effects.

The kernel-only owner-scoped catalog exposes `assistantConversation`, `assistantMessage`,
`assistantTurn`, `assistantToolCall` and `assistantInbox`. A conversation's `status` is computed from its latest turn,
so it needs no maintenance and restored history reports it correctly. It exposes neither provider keys nor provider settings.
Read access and demo write approval restrictions remain service responsibilities.

Terminal failures use `AssistantTurnFailure` codes (`provider-unavailable`, `provider-failed`,
`request-limit`, `tool-failed`, `execution-failed`), never provider diagnostic prose. A workflow defect,
such as a recorded step that no longer decodes, fails the turn with `execution-failed`. Services must use
account mutation admission before entering these transactions, including during workflow recovery,
so account disable/reset and queued work obey the shared lifecycle rules.

## Provider configuration and model streaming

`AssistantProviderConfiguration.layer` composes the provider repository and the existing persisted
configuration encryption-key service; it requires `DatabaseSession`, `AppConfig` and `SecureRandom`.
`configure(userId, accessClass, body)` and `remove(userId, accessClass)` reject demo sessions, take
the user's write lock, and admit the account inside their transaction. `metadata(userId)` returns
the effective settings, key presence, consent state and conversations with screenshot permission,
or `null`. The internal `effective(userId)` additionally returns a redacted key.

A submission includes the approved configuration binding on explicit opt-in or the current consent
ID. The binding covers the address, protocol, model, source and image support. The server associates
a fresh grant with the account and stamps each turn with that grant. The model checks the grant and
effective settings before each attempt, including summaries and retries. Screenshot permission
belongs to one conversation and grant. Revocation interrupts affected turns and keeps queued messages
in the transcript. Reauthorizing does not resume them.

A user override replaces the whole instance provider, including its authentication. Omitting
`apiKey` retains the encrypted key only when the base URL stays the same. A first keyless write
uses no authentication. The optional context window and output limit default to 496,000 and 32,000
tokens, from the instance settings or a user's override; the output limit must be below the window.
Removing the override deletes its key and falls back to the instance provider. To clear a key while retaining a keyless override, remove the override then configure it
again without a key. Instance defaults require both `SERVER_ASSISTANT_BASE_URL` and
`SERVER_ASSISTANT_MODEL`; `SERVER_ASSISTANT_API_KEY` is optional, and `SERVER_ASSISTANT_API`
(`openai-compatible` by default, `openai` or `anthropic`) chooses the API. OpenAI and
OpenAI-compatible base URLs include the API prefix (such as `/v1`); the Anthropic client adds `/v1`
itself. Base URLs cannot contain credentials, a query or a fragment. `openai-compatible` with an
`api.openai.com` base URL is refused, at startup and when a user saves it, because OpenAI serves its
current models' tools only through the Responses API that `openai` uses.

Keys use the existing `SubkeyCiphertext` envelope, dedicated HKDF context
`ryot/assistant/provider-api-key`, and authenticated user attribution. The shared encryption-key
retention check includes assistant ciphertext; missing or mismatched keys fail closed rather than
replacing a key needed by retained data. Copying ciphertext to another user fails authentication.
Provider keys do not appear in metadata, RyotQL, model events or errors.

`AssistantModel.live` provides the model through `EgressHttpClientLive`. `AssistantModel.layer`
requires an injected `HttpClient` for transport tests; workflow tests can instead inject the
`AssistantModel` service directly. `stream({ provider, prompt, tools, maxOutputTokens })` yields typed
`AssistantModelEvent` values: text deltas, reasoning deltas carrying their block ID and, once known,
what replaying the block needs (an OpenAI-compatible response field, an Anthropic signature or
redacted data, or an OpenAI reasoning item ID and its encrypted content), complete JSON tool calls
preserving `modelCallId`, malformed tool calls carrying their raw arguments, and finish reasons with
the provider's reported usage. The provider's API picks the model: `@effect/ai-openai` for OpenAI's
Responses API with `store: false`, encrypted reasoning, summarized reasoning and
`max_output_tokens`; `@effect/ai-openai-compat` for Chat Completions with `max_tokens`; or
`@effect/ai-anthropic` for the Messages API with `max_tokens`, adaptive thinking with summarized
display, non-strict tool schemas and the model's default temperature and effort. All stream through
one pipeline with Effect `LanguageModel`, and handle fragmented tool arguments. The clients fail the
stream when a tool call's arguments are not JSON
([Effect-TS/effect#12107](https://github.com/Effect-TS/effect/issues/12107)); the pipeline turns that
call, rebuilt from its streamed argument text, into a malformed tool call followed by a `tool-calls`
finish with no reported usage, so the round's usage is lost. Tool resolution is disabled and validation deferred, leaving argument validation,
approvals, dispatch, retry and round policy to the durable workflow. Provider-executed calls fail.
`assistantProviderPrompt(system, summary, messages, image, turnStart)` converts persisted text, reasoning, model tool
calls and results to an Effect prompt using the original provider call IDs; UI approval and preview
parts and capability writes are omitted. Every `preview-capture` part becomes a text caption naming
its plugin, draft revision and layout. Only the newest capture in the history is sent as an image,
a JPEG `file` part after its caption, when `image` carries its bytes; a caption says when a newer
capture replaced it. A compaction summary becomes a leading user message,
instruction parts become user text, and a retained result becomes its head, a marker naming its
`outputId` and its tail, rendered from the stored result so restored IDs stay correct. Consecutive
assistant messages become one provider message, and a round's reasoning, text and tool calls keep
the order the model produced them in. Reasoning is replayed with its stored block (its original
field, or its Anthropic signature or redacted data) because thinking providers reject tool-call
follow-ups without it; reasoning without one is not sent. Anthropic cache breakpoints mark the system message, which also covers the
tools, the last message before the newest turn (`turnStart`) and the last message.

A request fails if the stream sends nothing for two minutes. Retryable provider failures (rate
limits, server errors and transport failures) are retried up to four times with jittered backoff
that honors `Retry-After`, but only before any event was emitted. A rejected prompt that the
provider reports as too long fails with `context-overflow`; other failures become
`provider-failed`. Errors carry fixed codes without response bodies or diagnostics. Provider tracing
is disabled to keep SDK error and response data out of spans. Egress restrictions apply to every
request; local endpoints require an explicit `SERVER_EGRESS_ALLOWED_NETWORKS` allowance.

## Durable turn loop

`AssistantService` admits one active turn per conversation in a caller transaction, then dispatches
`AssistantTurnWorkflow` with the account identity and turn ID. Request IDs replay the existing turn
or queued message and reject changed text, before any capture check, so a retry still replays after a
newer capture replaced its capture. A new message's capture must be the person's current capture of
that plugin's draft, or the request fails with `capture-not-found`. A message sent while a turn is active is queued for it. The boot recovery pass dispatches admitted queued turns that committed
before workflow admission. The PostgreSQL workflow engine separately restores running and waiting
executions. Payloads contain no session credentials; each activity resolves the current trusted
account and every persistence transaction uses account mutation admission. Account reset removes
conversations, provider overrides and account-owned workflow executions.

Each model round is an activity. Text batches update one deterministic message for that round;
restarting an unfinished model request replaces that message instead of appending replayed deltas.
The completed round, including validated call arguments, enters the workflow journal before its
immutable calls are committed or dispatched. Calls have stable turn/round/position identities and
call-based owner replay keys. A call with invalid arguments, or to a tool name the model invented
(stored as an `unknown-tool` call with the name it sent), or whose arguments are not JSON (stored as a
`malformed-arguments` call with the raw text and replayed with empty arguments), is recorded like any
other; dispatching it fails, and the error becomes its result, so the model can correct the call in
the next round. Transcripts omit `unknown-tool` and `malformed-arguments` calls. Consecutive read-only calls that need no approval run concurrently;
every other call runs alone, in the order the model gave. The [agent tools](../agent-tools/README.md)
registry decides which calls require approval (`plugin_activate` when its build needs approval) and
revalidates that requirement before dispatch; a changed requirement
refuses the call. A `plugin_activate` call that requires approval stores the activation review on
the call, and dispatch passes it as the approved review once the user approves.

`execute` code runs as a child script-execution workflow of the turn, whose result the turn records
as the call's result. Its writes are approved one at a time: each one is recorded as a capability call
(ID `<execute call>:write:<host call index>`) that pauses the turn, and the child waits on its own
durable deferred for the decision. Deciding a capability call completes the child's deferred; deciding
any other call completes the turn's. An approved write dispatches only if the pinned capability still
matches the current catalog; declined or changed writes throw inside the code. Each write's outcome is
stored on its capability call. A write requested once the turn has ended is declined, and one left
undecided for 24 hours is declined for the user, recorded on its capability call as their decline is;
a decision the user records first stands.

A decision commits before its durable deferred is completed. Workflow replay reads the persisted
decision, covering a process exit between those operations. Duplicate decisions replay; competing
and stale decisions fail. Declines persist a tool result without dispatch. Every `execute` write,
and activating a plugin that grows its authority or changes stored data, require approval; private
plugin drafts do not. Demo accounts cannot decide or change provider settings.

A valid `question` call waits on the same durable deferred as an approval. `answer` commits the
answers as the call's result, then completes the deferred; the workflow skips a call that already has
a result. `todo` records nothing beyond its call, whose latest arguments the transcript shows as the
plan, and `read_result` reads the conversation's stored output by line range or pattern. These
Ryo-only tools live in `local-tools.ts` and never reach MCP.

Stopping a turn commits the interruption first, then completes each waiting approval or question
deferred with a decline, and starts the turn built from undelivered queued messages. The workflow observes the terminal status at its next step: streaming refuses to persist
more round text, settled calls are not dispatched, the next round returns no calls and finishing is a
no-op. A tool already running when the user stops finishes, but its result is not recorded.

The loop has no round or call limit. It ends when a round makes no calls and was not cut off, and
`complete` finds no queued message; failure appends any queued messages to the history. Each round
first delivers queued messages, then replays the whole conversation from the latest compaction:
every turn's text and tool traffic, and the reasoning the provider accepts back (`context.ts`).
Each streamed reasoning block records a `binding`, a fingerprint of the system prompt, the tools and
the provider's API and model, and how the prompt rendered its newest capture then. A block is
replayed only if it is of the provider's own format, its binding matches the current request, it
follows the latest compaction, and the capture before it still renders the same (shown, replaced or
captioned); OpenAI and OpenAI-compatible providers also replay only the current turn's. Restored reasoning has
no replay data. When the
provider accepts images, the round loads the newest capture's image by its capture ID. The system
prompt is Ryo's role, the shared `AgentGuidance` MCP agents also receive, and Ryo's own sections on
its chat tools, concurrent reads, stored outputs and replies; plugins' agent instructions reach Ryo
through the `search` namespace listing, as they reach MCP agents.

Prompt size is estimated from its characters, scaled by the last measured tokens per character
(3.5 characters per token before any measurement), plus 1,600 tokens per image. Images stay out of
the characters, and their cost is subtracted from the newest round's measured input tokens, which
include cache reads and writes. When the estimate passes the context window
minus a reserve of 15% (at least 16,000 tokens), older message groups are compacted: the round's own
request, with its system prompt, tools, image and replayable reasoning, ends with a user message
asking for a text-only summary under fixed headings, so the provider accepts the reasoning and reuses
its cache. A reply without text fails. A summary request that overflows is split in half and
retried; the second half follows the new summary, so its reasoning is dropped. The newest groups within about 15,000 tokens stay verbatim, and a
tool call never separates from its results. The summary is stored as a `compaction` part recording
the last summarized sequence; the full history stays stored and visible. A round compacts at most
once: an overflow reported by the provider compacts everything but the newest group and retries,
and a request that still does not fit, or leaves under 1,024 tokens for output, fails with
`request-limit`. Each request asks for the configured output limit, reduced to the room left in the
window.

A reply cut off at the output limit keeps its partial text, and the next round adds a user
instruction to continue where it stopped. Tools may return up to 8 MiB. Results over 50 KiB or 2,000
lines are stored whole in `assistant_tool_output` and recorded as `retained`, with a 24 KiB head and
8 KiB tail for the model. Provider failures are logged by code and persist only public failure codes.
Compiler failures instead become repair results containing the actual build diagnostics.

A tool outcome's message part is persisted beside its result in the same transaction: a
`plugin-preview` of a successful plugin build with a root screen, or the `preview-capture` that
`plugin_capture` returns. A tool message can't carry an image, so the prompt follows a round's tool
results with a user message of their captures' captions, and the newest capture's image reaches the
model like one the person sent. Ryo is offered `plugin_capture` only when the provider accepts images and the conversation allows screenshots.

All turn changes publish transaction-bound `assistant-updated` hints containing the conversation,
turn and revision. The live-update hub sends them only to the owning user's streams. These are
invalidation hints: clients read canonical messages and recover on reconnect rather than applying
text deltas from the transport.

HTTP routes call the assistant and provider configuration owners. Feature Layers compose the
registry and provider services; boot registers runtime workflows before recovering
queued admissions and opening the HTTP listener.

## Backups

Assistant conversation history and user provider overrides are ephemeral and are not exported or
restored in account backups.
