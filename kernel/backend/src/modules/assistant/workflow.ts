import {
	AssistantApprovalDecision,
	AssistantTurnFailure,
} from "@ryot-io/contract/modules/assistant/schemas";
import { UserId } from "@ryot-io/contract/schema/brands";
import { Schema } from "effect";
import { DurableDeferred, Workflow } from "effect/workflow";

export const AssistantTurnWorkflow = Workflow.make("AssistantTurnWorkflow", {
	success: Schema.Void,
	error: AssistantTurnFailure,
	idempotencyKey: ({ turnId }) => turnId,
	payload: Schema.Struct({
		userId: UserId,
		turnId: Schema.String,
		applicationId: Schema.optionalKey(Schema.String),
	}),
});

export const assistantApproval = (callId: string) =>
	DurableDeferred.make(`approval:${callId}`, { success: AssistantApprovalDecision });

/** The idempotency key of a turn's tool call, which also names the execution of an `execute` call. */
export const assistantCallKey = (turnId: string, callId: string) => `assistant:${turnId}:${callId}`;
