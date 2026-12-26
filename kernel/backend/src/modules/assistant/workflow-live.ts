import {
	type AssistantToolCall,
	AssistantTurnFailure,
} from "@ryot-io/contract/modules/assistant/schemas";
import { Cause, Effect, Exit, Layer, Option, Schema } from "effect";
import { DurableDeferred } from "effect/workflow";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { agentExecutionResult } from "#modules/agent-tools/execution";
import { dispatchAdmittedWorkflow } from "#modules/mutations/workflow-dispatch";
import { ScriptExecutionWorkflow } from "#modules/scripts/executions/workflow";
import { ScriptExecutionWorkflowPayload } from "#modules/scripts/executions/workflow-payload";
import { CurrentApplication } from "#platform/application";
import { implementWorkflow, makeActivity } from "#platform/workflow/scope";

import { concurrentBatches } from "./local-tools";
import { AssistantRound, type AssistantTurnPayload, AssistantTurnRuntime } from "./turn-runtime";
import { assistantApproval, AssistantTurnWorkflow } from "./workflow";

const PreparedExecution = Schema.Struct({
	executionId: Schema.String,
	payload: ScriptExecutionWorkflowPayload,
});
const executionFailure = (): AssistantTurnFailure => ({ code: "execution-failed" });
const activity = <E, R>(name: string, execute: Effect.Effect<void, E, R>) =>
	makeActivity({
		name,
		success: Schema.Void,
		error: AssistantTurnFailure,
		execute: execute.pipe(Effect.mapError(executionFailure)),
	});

export const AssistantWorkflowLive = Layer.unwrap(
	Effect.gen(function* () {
		const runtime = yield* AssistantTurnRuntime;
		return implementWorkflow(AssistantTurnWorkflow, (payload: AssistantTurnPayload) =>
			Effect.gen(function* () {
				const awaitDecision = Effect.fn(function* (callId: string) {
					const decision = yield* runtime
						.decision(payload, callId)
						.pipe(Effect.mapError(executionFailure));
					if (decision === null) {
						yield* DurableDeferred.await(assistantApproval(callId));
					}
				});
				const dispatch = (name: string, callId: string) =>
					makeActivity({
						name,
						error: AssistantTurnFailure,
						success: Schema.NullOr(Schema.Union([Schema.String, PreparedExecution])),
						execute: runtime
							.dispatch(payload, callId)
							.pipe(
								Effect.provideService(CurrentApplication, payload.applicationId),
								Effect.mapError(executionFailure),
							),
					});
				if (!(yield* runtime.isActive(payload).pipe(Effect.mapError(executionFailure)))) {
					return undefined;
				}
				const settle = Effect.fn(function* (call: AssistantToolCall) {
					if (call.requiresApproval) {
						yield* awaitDecision(call.id);
					}
					let pending = yield* dispatch(`call:${call.id}`, call.id);
					while (typeof pending === "string") {
						yield* awaitDecision(pending);
						pending = yield* dispatch(`call:${call.id}:after:${pending}`, call.id);
					}
					if (pending !== null) {
						// The code runs as a child, whose writes wait for their own decisions.
						const { executionId } = pending;
						const exit = yield* dispatchAdmittedWorkflow(
							yield* WorkflowEngine,
							ScriptExecutionWorkflow,
							payload.userId,
							{ executionId, payload: pending.payload },
						).pipe(
							Effect.map(Exit.succeed),
							Effect.catch((error) => Effect.succeed(Exit.fail(error))),
						);
						yield* activity(
							`call:${call.id}:execution`,
							Effect.flatMap(agentExecutionResult(executionId, exit), (result) =>
								runtime.recordExecution(payload, call.id, result),
							),
						);
					}
				});
				for (let round = 1; ; round += 1) {
					const result = yield* makeActivity({
						success: AssistantRound,
						error: AssistantTurnFailure,
						name: `round:${round}:generate`,
						execute: runtime
							.generate(payload, round)
							.pipe(
								Effect.mapError((error) =>
									Schema.decodeUnknownOption(AssistantTurnFailure)(error).pipe(
										Option.getOrElse(executionFailure),
									),
								),
							),
					});
					yield* activity(`round:${round}:persist`, runtime.recordRound(payload, round, result));
					for (const batch of concurrentBatches(result.calls)) {
						yield* Effect.forEach(batch, settle, { discard: true, concurrency: "unbounded" });
					}
					if (
						result.calls.length === 0 &&
						!result.continued &&
						(yield* makeActivity({
							success: Schema.Boolean,
							error: AssistantTurnFailure,
							name: `round:${round}:complete`,
							execute: runtime.finish(payload, null).pipe(Effect.mapError(executionFailure)),
						}))
					) {
						return undefined;
					}
				}
			}).pipe(
				Effect.catch((error) =>
					activity("fail", runtime.finish(payload, error).pipe(Effect.asVoid)),
				),
				Effect.catchCauseIf(Cause.hasDies, (cause) =>
					Effect.logError("Assistant turn workflow crashed", cause).pipe(
						Effect.andThen(
							activity("fail", runtime.finish(payload, executionFailure()).pipe(Effect.asVoid)),
						),
					),
				),
			),
		);
	}),
);
