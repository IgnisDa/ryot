import { SandboxRunError } from "@ryot-app/contract/errors";
import type { ExecutionLane } from "@ryot-app/contract/modules/automations/lifecycle";
import type { SandboxExecutionGrants } from "@ryot-app/contract/modules/scripts/schemas";
import type { JsonValue } from "@ryot-app/contract/schema/json";
import {
	type WorkflowReplayJournalEntry,
	workflowReplayJournalEntrySchema,
} from "@ryot-app/plugin-backend-sdk/workflow/protocol";
import { SandboxAdmissionLease } from "@ryot-app/sandbox/host/admission";
import { SandboxExecutor } from "@ryot-app/sandbox/host/executor";
import { sandboxInlineDurableCapabilities } from "@ryot-app/sandbox/host/host-execution-policy";
import { memorySandboxJournal } from "@ryot-app/sandbox/host/pinned-journal";
import { SandboxRecoveryIdentity } from "@ryot-app/sandbox/host/recovery-store";
import { SidecarRecoverySuspended } from "@ryot-app/sandbox/host/supervisor";
import { isObjectRecord } from "@ryot-app/ts-utils/predicates";
import { Cause, Effect, Exit, Option, Schema } from "effect";
import { DurableDeferred } from "effect/workflow";
import { WorkflowEngine, WorkflowInstance } from "effect/workflow/WorkflowEngine";

import type { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";
import { ScriptInlineProgress } from "#modules/scripts/host/http-progress";
import { CurrentJobId } from "#platform/jobs/worker";
import { WorkflowStepScope } from "#platform/workflow/scope";

import { isSandboxCapabilityAllowed, type ScriptRunInput } from "../authorization/capabilities";
import { SandboxDurableHostDispatcher } from "../host/durable-dispatcher";
import { ExecutableArtifacts } from "../registry/executable-artifacts";
import { KernelWorkflowReferences } from "../registry/kernel-workflow-references";
import { SandboxExecutionResult, stampSandboxExecutionError } from "./result";
import { infrastructureRunError } from "./run-error";

/** One replay of a workflow step, over the journal its execution has recorded so far. */
export type SandboxReplayInput = {
	readonly activity?: true;
	readonly context: unknown;
	readonly startedAt: string;
	readonly lane: ExecutionLane;
	readonly executionId: string;
	readonly checkpoint?: JsonValue;
	readonly recoveryAttempt?: number;
	readonly workflowExecutionId: string;
	readonly grants?: SandboxExecutionGrants;
	readonly principal: ScriptExecutionPrincipal;
	readonly journal: ReadonlyArray<WorkflowReplayJournalEntry>;
	/** The compiled code of a run with no stored script, such as model-written code. */
	readonly artifact?: Pick<ScriptRunInput, "compiledCode" | "compiledFormat">;
};

const SandboxReplayResult = Schema.Struct({
	recovery: Schema.optional(SandboxRecoveryIdentity),
	...SandboxExecutionResult.fields,
	pendingInline: Schema.Array(ScriptInlineProgress),
	inline: Schema.Array(workflowReplayJournalEntrySchema),
});
export type SandboxReplayResult = Schema.Schema.Type<typeof SandboxReplayResult>;

export class SandboxRecoverySuspended extends Schema.TaggedError<
	SandboxRecoverySuspended,
	{ readonly brand: unique symbol }
>()("SandboxRecoverySuspended", { instance: Schema.String }) {}

export const sandboxRecoveryExecutionId = (executionId: string, attempt: number) =>
	`${executionId}-recovery-${attempt}`;

const SandboxReplayError = Schema.Union([SandboxRunError, SandboxRecoverySuspended]);

const toReplayError = (error: unknown) =>
	error instanceof SandboxRunError || error instanceof SandboxRecoverySuspended
		? error
		: infrastructureRunError(error);

const replayKey = ({ executionId, recoveryAttempt }: SandboxReplayInput) =>
	recoveryAttempt === undefined || recoveryAttempt === 0
		? executionId
		: sandboxRecoveryExecutionId(executionId, recoveryAttempt);

const encodeJournalEntry = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const executeSandboxReplay = Effect.fn("executeSandboxReplay")(function* (
	input: SandboxReplayInput,
) {
	const { lane } = input;
	yield* Effect.annotateCurrentSpan({
		executionId: input.executionId,
		scriptId: input.principal.scriptId,
		...("userId" in input.principal.subject ? { userId: input.principal.subject.userId } : {}),
	});
	const artifacts = yield* ExecutableArtifacts;
	const sandbox = yield* SandboxExecutor;
	const dispatcher = yield* SandboxDurableHostDispatcher;
	const replayJournal = memorySandboxJournal(
		yield* Effect.forEach(input.journal, ({ value, request }) =>
			encodeJournalEntry({ value, request }),
		).pipe(Effect.orDie),
	);
	return yield* Effect.scoped(
		Effect.gen(function* () {
			const lease = yield* sandbox.reserve(input.principal, lane);
			const artifact = input.artifact ?? (yield* artifacts.get(input.principal));
			const inlineCapabilities = sandboxInlineDurableCapabilities(input.principal).filter(
				(capability) => isSandboxCapabilityAllowed(input, capability),
			);
			const grants =
				isObjectRecord(input.context) &&
				(typeof input.context["artifactHandle"] === "string" ||
					isObjectRecord(input.context["ingestionArtifact"]) ||
					isObjectRecord(input.context["ingestionArtifacts"]))
					? yield* Effect.flatMap(KernelWorkflowReferences, (references) =>
							references.resolveArtifactGrants(
								input.context,
								input.principal.subject,
								input.grants,
							),
						)
					: input.grants;

			const result = yield* sandbox
				.run({
					lane,
					replayJournal,
					context: input.context,
					...(input.checkpoint === undefined ? {} : { checkpoint: input.checkpoint }),
					startedAt: input.startedAt,
					principal: input.principal,
					executionId: input.executionId,
					compiledCode: artifact.compiledCode,
					compiledFormat: artifact.compiledFormat,
					workflowExecutionId: input.workflowExecutionId,
					...(input.activity ? { harvestRoot: "output" } : {}),
					...(grants ? { grants } : {}),
					inlineDurableHost: {
						capabilities: inlineCapabilities,
						// Host calls run on the resident sidecar's fibers, which keep the job that started it;
						// the workflow works for its execution, not a job.
						settle: (requests, wait, checkpoint) =>
							dispatcher
								.settleInline(
									requests,
									input.context,
									input.principal,
									lane,
									input.workflowExecutionId,
									input.startedAt,
									wait,
									checkpoint,
								)
								.pipe(Effect.provideService(CurrentJobId, null)),
					},
				})
				.pipe(Effect.provideService(SandboxAdmissionLease, lease));
			const pendingInline = yield* Schema.decodeUnknownEffect(Schema.Array(ScriptInlineProgress))(
				result.pendingInline,
			).pipe(
				Effect.mapError(
					() =>
						new SandboxRunError({
							kind: "infrastructure",
							message: "Sandbox inline progress is invalid",
						}),
				),
			);

			return {
				pendingInline,
				logs: result.logs,
				value: result.value,
				timing: result.timing,
				inline: result.inline,
				harvest: result.harvest,
				recovery: result.recovery,
				status: "completed" as const,
				error:
					result.error === null ? null : stampSandboxExecutionError(input.principal, result.error),
			};
		}).pipe(
			Effect.catchIf(
				(error) => error instanceof SidecarRecoverySuspended,
				(error) => new SandboxRecoverySuspended({ instance: error.instance }),
			),
		),
	);
});

/**
 * Runs a replay inside the workflow's activation and records its outcome as a step, so a later
 * activation reads the outcome instead of running the script again. A defect or interruption
 * records nothing, and the next activation runs the replay again.
 */
export const recordedSandboxReplay = Effect.fn("recordedSandboxReplay")(function* (
	input: SandboxReplayInput,
) {
	const engine = yield* WorkflowEngine;
	const instance = yield* WorkflowInstance;
	const deferred = DurableDeferred.make(
		`${yield* WorkflowStepScope}sandbox-replay/${replayKey(input)}`,
		{ error: SandboxReplayError, success: SandboxReplayResult },
	);
	const stored = yield* engine.deferredResult(deferred);
	const result = Option.isSome(stored)
		? yield* stored.value
		: yield* Effect.uninterruptibleMask((restore) =>
				Effect.gen(function* () {
					const exit = yield* restore(executeSandboxReplay(input)).pipe(
						Effect.mapError(toReplayError),
						Effect.exit,
					);
					if (
						Exit.isFailure(exit) &&
						(Cause.hasDies(exit.cause) || Cause.hasInterrupts(exit.cause))
					) {
						return yield* exit;
					}
					yield* engine.deferredDone(deferred, {
						exit,
						deferredName: deferred.name,
						executionId: instance.executionId,
						workflowName: instance.workflow._tag,
					});
					return yield* exit;
				}),
			);
	if (result.recovery !== undefined) {
		const sandbox = yield* SandboxExecutor;
		yield* sandbox.completeRecovery(result.recovery);
	}
	return result;
});
