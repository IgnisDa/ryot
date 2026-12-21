import { badRequest, SandboxRunError, unknownToMessage } from "@ryot-io/contract/errors";
import { SandboxCompilationFailure } from "@ryot-io/contract/modules/scripts/schemas";
import { isSandboxHostCapability } from "@ryot-io/contract/modules/scripts/wire";
import { AccessClass, type WriteAccess } from "@ryot-io/contract/oauth";
import { SandboxScriptId, type UserId } from "@ryot-io/contract/schema/brands";
import { Capability } from "@ryot-io/contract/schema/capability";
import { JsonValue } from "@ryot-io/contract/schema/json";
import type { AgentToolResult } from "@ryot-io/contract/schema/tool-result";
import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	type WorkflowDurableResult,
	workflowDurableResultSchema,
} from "@ryot-io/plugin-backend-sdk/workflow/protocol";
import { CompilerWorkerUnavailable } from "@ryot-io/plugin-build/worker/pool";
import { SANDBOX_LIMITS } from "@ryot-io/sandbox/protocol/limits";
import { utf8ByteLength } from "@ryot-io/ts-utils/bytes";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Cause, Context, Effect, Exit, Layer, Option, Schema } from "effect";
import { Workflow } from "effect/workflow";

import { AuthService } from "#modules/accounts/auth/service";
import { idempotencyIdentity, makeIdempotencyKeys } from "#modules/mutations/idempotency";
import { isSandboxCapabilityAllowed } from "#modules/scripts/authorization/capabilities";
import type { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";
import { SandboxExecutionResult } from "#modules/scripts/executions/result";
import { ScriptExecutionWorkflow } from "#modules/scripts/executions/workflow";
import type { ScriptExecutionWorkflowPayload } from "#modules/scripts/executions/workflow-payload";
import { AgentCapabilityCalls } from "#modules/scripts/host/agent-capabilities";
import { durableHostFailure } from "#modules/scripts/host/durable-dispatcher";
import { SandboxCompiler } from "#modules/scripts/registry/compiler";
import { CurrentApplication } from "#platform/application";
import { DatabaseSession } from "#platform/db/session";
import { type DeferredCompletion, DeferredCompletions } from "#platform/jobs/completion";
import { MessageRegistry } from "#platform/messages";
import { truncateJsonResult } from "#platform/tool-result";
import { TransientValues } from "#platform/transient-values";
import { awaitCompletionWithin, CompletionExpired } from "#platform/workflow/await-job";
import { settledNotificationStatement } from "#platform/workflow/execution-notifications";
import { makeActivity } from "#platform/workflow/scope";

import { type AgentAccount, CapabilityCatalog, capabilityPin } from "./catalog";
import {
	changeDeclined,
	confirmationUnavailable,
	executeSource,
	referencedCapabilities,
} from "./execute";

/** How the code's writes are decided: by the credential, by the caller, or by an assistant turn's user. */
const AgentWrites = Schema.Union([
	Schema.TaggedStruct("approve", {}),
	Schema.TaggedStruct("decline", { reason: Schema.Literals(["read-only", "unavailable"]) }),
	Schema.TaggedStruct("caller", {}),
	Schema.TaggedStruct("assistant", { turnId: Schema.String, callId: Schema.String }),
]);
export type AgentWrites = typeof AgentWrites.Type;

const AgentCaller = Schema.Struct({
	writes: AgentWrites,
	actor: Schema.String,
	accessClass: AccessClass,
	applicationId: Schema.optionalKey(Schema.String),
});
export type AgentWrite = {
	readonly index: number;
	readonly input: JsonValue;
	readonly capability: Capability;
};

type AgentCaller = typeof AgentCaller.Type;

/** The write the caller has to confirm, kept for it while the execution waits. */
const PendingWrite = Schema.Struct({ input: JsonValue, index: Schema.Int, capability: Capability });
const PendingWriteJson = Schema.fromJsonString(PendingWrite);

export const agentExecutionId = (userId: UserId, key: string) =>
	`agent-${sha256Hex(stableStringify([userId, key]))}`;

const pendingWriteKey = (executionId: string) => `agent-write/${executionId}`;

/** The error a declined write's deferred completes with; any other error refuses the write with it. */
export const declinedWrite = "declined";

const WRITE_CONFIRMATION_EXPIRY = "24 hours";

/** The deferred an execution awaits for the decision on its write at `index`. */
export const agentWriteDecision = (executionId: string, index: number): DeferredCompletion => ({
	executionId,
	deferredName: `write-${index}`,
	workflowName: ScriptExecutionWorkflow._tag,
});

/**
 * An assistant turn's approvals: records a write for its user's decision and stores each write's outcome.
 * `request` answers with a decision already made, or null while the user has not decided.
 */
export class AgentWriteApprovals extends Context.Service<
	AgentWriteApprovals,
	{
		/** Declines an expired write for its user as their decline would, unless they decided it; answers the decision. */
		readonly expire: (
			owner: { readonly userId: UserId; readonly turnId: string; readonly callId: string },
			index: number,
		) => Effect.Effect<"approve" | "decline">;
		readonly settle: (
			owner: { readonly userId: UserId; readonly turnId: string; readonly callId: string },
			index: number,
			outcome: JsonValue,
		) => Effect.Effect<void>;
		readonly request: (
			owner: { readonly userId: UserId; readonly turnId: string; readonly callId: string },
			write: AgentWrite,
		) => Effect.Effect<null | "approve" | "decline">;
	}
>()("@ryot-io/kernel-backend/modules/agent-tools/execution/AgentWriteApprovals") {}

const writeAccessOf = (writes: AgentWrites): WriteAccess => {
	if (writes._tag === "approve") {
		return "unattended";
	}
	return writes._tag === "decline" && writes.reason === "read-only" ? "none" : "confirm";
};

const declineReason = (writes: Extract<AgentWrites, { _tag: "decline" }>): Message =>
	writes.reason === "read-only"
		? kernelMessage("error.agent-tools.read-only-connection")
		: confirmationUnavailable;

const ResolvedCall = Schema.Union([
	Schema.Struct({ capability: Capability }),
	Schema.Struct({ failure: Schema.String }),
]);

export const AgentCapabilityCallsLive = Layer.effect(
	AgentCapabilityCalls,
	Effect.gen(function* () {
		const auth = yield* AuthService;
		const catalog = yield* CapabilityCatalog;
		const messages = yield* MessageRegistry;
		const session = yield* DatabaseSession;
		const transient = yield* TransientValues;
		const completions = yield* DeferredCompletions;
		const approvals = yield* AgentWriteApprovals;
		const failure = (error: unknown) =>
			messages.errorForModel(error).pipe(
				Effect.orDie,
				Effect.map((message) => durableHostFailure(message)),
			);
		return AgentCapabilityCalls.of({
			dispatch: ({ index, caller, request, principal, executionId }) =>
				Effect.gen(function* () {
					const { actor, writes, accessClass, applicationId } = yield* Schema.decodeUnknownEffect(
						AgentCaller,
					)(caller).pipe(Effect.orDie);
					const { subject } = principal;
					if (subject.type !== "agent") {
						return yield* Effect.die("Capability calls run only for model-written code");
					}
					const userId = subject.userId;
					const account = auth
						.resolveTrustedAccount(userId)
						.pipe(
							Effect.map((trusted): AgentAccount => ({
								...trusted,
								actor,
								authorization: { accessClass, writeAccess: writeAccessOf(writes) },
							})),
						);
					const owner = writes._tag === "assistant" ? { userId, ...writes } : null;
					const settle = (outcome: JsonValue) =>
						owner === null ? Effect.void : approvals.settle(owner, index, outcome);
					const resolved = yield* makeActivity({
						success: ResolvedCall,
						name: `agent-capability-${index}-resolve`,
						execute: Effect.flatMap(account, (resolvedAccount) =>
							catalog.resolve(resolvedAccount, request.id),
						).pipe(
							Effect.map(({ capability }) => ({ capability })),
							Effect.catch((error) =>
								messages.errorForModel(error).pipe(
									Effect.orDie,
									Effect.map((message) => ({ failure: message })),
								),
							),
						),
					});
					if ("failure" in resolved) {
						return durableHostFailure(resolved.failure);
					}
					const { capability } = resolved;
					const write = !capability.hints.readOnly;
					// Runs the call once it is allowed; a write whose capability changed since it was asked for is refused.
					const invoke = makeActivity({
						name: `agent-capability-${index}`,
						success: workflowDurableResultSchema,
						execute: Effect.gen(function* () {
							const resolvedAccount = yield* account;
							const entry = yield* catalog.resolve(resolvedAccount, request.id);
							if (write && capabilityPin(entry.capability) !== capabilityPin(capability)) {
								yield* settle({ error: "capability-changed" });
								return yield* badRequest(kernelMessage("error.agent-tools.capability-changed"));
							}
							const value = yield* catalog
								.invoke(resolvedAccount, entry, request.input, {
									idempotencyKey: `${executionId}:${index}`,
								})
								.pipe(Effect.provideService(CurrentApplication, applicationId));
							if (write) {
								yield* settle(value);
							}
							return { value, state: "success" as const };
						}).pipe(
							Effect.catch((error) =>
								Effect.gen(function* () {
									const result = yield* failure(error);
									if (write && result.state === "failure") {
										yield* settle({ error: result.error.message });
									}
									return result;
								}),
							),
						),
					});
					const refuse = (result: Effect.Effect<WorkflowDurableResult>) =>
						makeActivity({
							name: `agent-capability-${index}`,
							success: workflowDurableResultSchema,
							execute: Effect.andThen(
								owner === null ? Effect.void : settle({ declined: true }),
								result,
							),
						});
					const decline = (reason: Message) => refuse(failure(badRequest(reason)));
					if (!write || writes._tag === "approve") {
						return yield* invoke;
					}
					if (writes._tag === "decline") {
						return yield* decline(declineReason(writes));
					}
					const pending: AgentWrite = { index, capability, input: request.input };
					if (owner === null) {
						// The caller's decision removes the write; one left undecided goes with the execution.
						yield* Workflow.addFinalizer(() =>
							transient.remove(pendingWriteKey(executionId)).pipe(Effect.ignore),
						);
					}
					const refusal = yield* awaitCompletionWithin(
						`write-${index}`,
						WRITE_CONFIRMATION_EXPIRY,
						(completes) =>
							(owner === null
								? session.transaction(
										Effect.gen(function* () {
											yield* transient.set(
												pendingWriteKey(executionId),
												yield* Schema.encodeEffect(PendingWriteJson)(pending),
											);
											yield* session.run((db) =>
												db.execute(
													settledNotificationStatement({
														executionId,
														workflowName: ScriptExecutionWorkflow._tag,
													}),
												),
											);
										}),
									)
								: Effect.gen(function* () {
										const decision = yield* approvals.request(owner, pending);
										if (decision !== null) {
											yield* session.transaction(
												completions.complete(
													completes,
													decision === "approve" ? null : declinedWrite,
												),
											);
										}
									})
							).pipe(Effect.orDie),
					).pipe(
						Effect.as(null),
						Effect.catch((error) => Effect.succeed(error)),
					);
					if (refusal === null) {
						return yield* invoke;
					}
					if (refusal instanceof CompletionExpired) {
						const decision = yield* makeActivity({
							name: `agent-capability-${index}-expire`,
							success: Schema.Literals(["approve", "decline"]),
							execute:
								owner === null
									? removePendingWrite(executionId, index).pipe(
											Effect.provideService(TransientValues, transient),
											Effect.orDie,
											Effect.as("decline" as const),
										)
									: approvals.expire(owner, index),
						});
						return yield* decision === "approve" ? invoke : decline(changeDeclined);
					}
					return yield* refusal === declinedWrite
						? decline(changeDeclined)
						: refuse(Effect.succeed(durableHostFailure(refusal)));
				}),
		});
	}),
);

/** The `execute` tool's output: the code's value, or the bounded form of one too large to return. */
export const agentToolOutput = (result: AgentToolResult, byteBudget?: number) =>
	truncateJsonResult(result.truncated === false ? result.value : result, byteBudget);

const executionFailure = (executionId: string, message: string): JsonValue => ({
	logs: [],
	value: null,
	executionId,
	error: { message },
});

/** The bounded tool result of a settled execution of model-written code. */
export const agentExecutionResult = Effect.fnUntraced(function* (
	executionId: string,
	exit: Exit.Exit<unknown, unknown>,
) {
	if (Exit.isFailure(exit)) {
		const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
		return truncateJsonResult(
			executionFailure(
				executionId,
				error instanceof SandboxRunError
					? error.message
					: unknownToMessage(Cause.squash(exit.cause)),
			),
		);
	}
	const decoded = Schema.decodeUnknownOption(SandboxExecutionResult)(exit.value);
	if (Option.isNone(decoded)) {
		return truncateJsonResult(executionFailure(executionId, "Invalid agent execution result"));
	}
	const { logs, error, value, agentCodeFailed } = decoded.value;
	return truncateJsonResult(
		yield* Schema.decodeUnknownEffect(JsonValue)({
			logs,
			executionId,
			value: value ?? null,
			// The code's own failure carries only its kind and message; a sandbox failure is reported whole.
			error:
				error !== null && agentCodeFailed ? { kind: error.kind, message: error.message } : error,
		}).pipe(Effect.orDie),
	);
});

type PreparedAgentExecution =
	| { readonly _tag: "completed"; readonly result: AgentToolResult }
	| {
			readonly _tag: "start";
			readonly executionId: string;
			readonly payload: ScriptExecutionWorkflowPayload;
	  };

/**
 * Compiles model-written code into the payload of its script-execution workflow. Code that does not compile
 * or asks for capabilities agents cannot use settles here, with no execution.
 */
export const prepareAgentExecution = Effect.fn("prepareAgentExecution")(function* (
	account: AgentAccount,
	input: { readonly key: string; readonly code: string; readonly writes: AgentWrites },
) {
	const catalog = yield* CapabilityCatalog;
	const compiler = yield* SandboxCompiler;
	const userId = account.user.id;
	const { accessClass } = account.authorization;
	const executionId = agentExecutionId(userId, input.key);
	const applicationId = yield* CurrentApplication;
	const source = executeSource(
		input.code,
		referencedCapabilities(input.code, yield* catalog.list(account)),
	);
	if (utf8ByteLength(source) > SANDBOX_LIMITS.compiler.sourceBytes) {
		return yield* badRequest(
			kernelMessage("error.scripts.source-too-large", {
				maxBytes: SANDBOX_LIMITS.compiler.sourceBytes,
			}),
		);
	}
	const keys = yield* makeIdempotencyKeys;
	const identity = idempotencyIdentity({
		userId,
		key: input.key,
		kind: "agent-execution",
		request: { source, accessClass },
	});
	yield* (yield* DatabaseSession)
		.transaction(keys.once(identity, Schema.Null, Effect.succeed(null)))
		.pipe(
			Effect.catchTag("IdempotencyConflict", () =>
				badRequest(kernelMessage("error.scripts.execution-key-reused")),
			),
		);
	const settled = (result: unknown) =>
		Schema.decodeUnknownEffect(JsonValue)(result).pipe(
			Effect.orDie,
			Effect.map((json): PreparedAgentExecution => ({
				_tag: "completed",
				result: truncateJsonResult(json),
			})),
		);
	type Compiled =
		| { readonly failure: string }
		| { readonly diagnostics: SandboxCompilationFailure["diagnostics"] }
		| { readonly value: Effect.Success<ReturnType<typeof compiler.compile>> };
	const compiled = yield* compiler.compile(source).pipe(
		Effect.map((value): Compiled => ({ value })),
		Effect.catch((error): Effect.Effect<Compiled, SandboxRunError> => {
			if (error instanceof SandboxCompilationFailure) {
				return Effect.succeed({ diagnostics: error.diagnostics });
			}
			// An unavailable compiler says nothing about the source, so the same request can run once it recovers.
			if (error instanceof CompilerWorkerUnavailable) {
				return Effect.fail(
					new SandboxRunError({
						kind: "resource-unavailable",
						message:
							"The script compiler is temporarily unavailable. This is a Ryot platform failure, not a problem with the submitted code; try again shortly.",
					}),
				);
			}
			return Effect.succeed({ failure: unknownToMessage(error) });
		}),
	);
	if ("diagnostics" in compiled) {
		return yield* settled({
			logs: [],
			value: null,
			executionId,
			diagnostics: compiled.diagnostics,
		});
	}
	if ("failure" in compiled) {
		return yield* settled(executionFailure(executionId, compiled.failure));
	}
	const { manifest, javascript } = compiled.value;
	if (manifest.kind !== "assistant-program") {
		return yield* settled(
			executionFailure(executionId, "Agent source must define an assistant program"),
		);
	}
	const subject = { userId, accessClass, type: "agent" as const };
	const principal: ScriptExecutionPrincipal = {
		subject,
		providerId: null,
		metadata: manifest,
		pluginRevision: null,
		scriptSlug: manifest.slug,
		contentHash: sha256Hex(javascript),
		scriptId: SandboxScriptId.make(executionId),
	};
	for (const capability of manifest.capabilities) {
		if (
			!isSandboxHostCapability(capability) ||
			!isSandboxCapabilityAllowed({ principal }, capability)
		) {
			return yield* settled(
				executionFailure(executionId, `Agent capability is not permitted: ${capability}`),
			);
		}
	}
	return {
		executionId,
		_tag: "start",
		payload: {
			subject,
			input: {},
			executionId,
			lane: "interactive",
			resolutionMode: "exact",
			resultMode: "execution",
			scriptId: principal.scriptId,
			agent: {
				source,
				metadata: manifest,
				compiledCode: javascript,
				scriptSlug: manifest.slug,
				caller: {
					...(applicationId ? { applicationId } : {}),
					accessClass,
					writes: input.writes,
					actor: account.actor ?? "assistant",
				} satisfies AgentCaller,
			},
		},
	} satisfies PreparedAgentExecution;
});

/** Removes the write an execution waits for its caller to confirm, if it is still the write at `index`. */
export const removePendingWrite = Effect.fn("removePendingWrite")(function* (
	executionId: string,
	index: number,
) {
	const values = yield* TransientValues;
	const key = pendingWriteKey(executionId);
	const stored = yield* values.get(key);
	if (
		stored !== null &&
		Option.getOrNull(Schema.decodeOption(PendingWriteJson)(stored))?.index === index
	) {
		yield* values.removeIfEquals(key, stored);
	}
});

/** The write an execution waits for its caller to confirm, if it waits for one. */
export const readPendingWrite = Effect.fn("readPendingWrite")(function* (executionId: string) {
	const stored = yield* (yield* TransientValues).get(pendingWriteKey(executionId));
	return stored === null ? null : Option.getOrNull(Schema.decodeOption(PendingWriteJson)(stored));
});
