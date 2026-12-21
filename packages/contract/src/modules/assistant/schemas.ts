import { Schema } from "effect";

import { AgentToolName } from "../../schema/agent-tool";
import {
	AssistantConversationId,
	AssistantMessageId,
	AssistantToolCallId,
	AssistantTurnId,
	PluginCaptureId,
	PluginId,
} from "../../schema/brands";
import { Capability } from "../../schema/capability";
import { JsonValue } from "../../schema/json";
import { AgentToolResult } from "../../schema/tool-result";
import { HttpUrl, strictStruct } from "../../schema/utils";
import { PluginCaptureLayout, PluginDraftIdentity, PluginDraftRevision } from "../plugins/drafts";
import { PluginActivationReview } from "../plugins/schemas";

export const AssistantTurnStatus = Schema.Literals([
	"queued",
	"running",
	"awaiting-approval",
	"awaiting-input",
	"completed",
	"failed",
	"interrupted",
]);
export type AssistantTurnStatus = typeof AssistantTurnStatus.Type;
export const AssistantUsagePurpose = Schema.Literals(["round", "summary"]);
export type AssistantUsagePurpose = typeof AssistantUsagePurpose.Type;
export const AssistantApprovalDecision = Schema.Literals(["approve", "decline"]);
export type AssistantApprovalDecision = typeof AssistantApprovalDecision.Type;
export const AssistantLocalToolName = Schema.Literals(["read_result", "todo", "question"]);
export type AssistantLocalToolName = typeof AssistantLocalToolName.Type;
export const AssistantToolName = Schema.Union([AgentToolName, AssistantLocalToolName]);
export type AssistantToolName = typeof AssistantToolName.Type;
export const AssistantToolCall = Schema.Union([
	strictStruct({
		arguments: JsonValue,
		tool: AssistantToolName,
		id: AssistantToolCallId,
		kind: Schema.Literal("tool"),
		requiresApproval: Schema.Boolean,
		modelCallId: Schema.NonEmptyString,
		review: Schema.optionalKey(PluginActivationReview),
	}),
	strictStruct({
		arguments: JsonValue,
		id: AssistantToolCallId,
		tool: Schema.NonEmptyString,
		modelCallId: Schema.NonEmptyString,
		kind: Schema.Literal("unknown-tool"),
		requiresApproval: Schema.Literal(false),
	}),
	strictStruct({
		id: AssistantToolCallId,
		tool: Schema.NonEmptyString,
		rawArguments: Schema.String,
		modelCallId: Schema.NonEmptyString,
		requiresApproval: Schema.Literal(false),
		kind: Schema.Literal("malformed-arguments"),
	}),
	strictStruct({
		arguments: JsonValue,
		capability: Capability,
		id: AssistantToolCallId,
		parentId: AssistantToolCallId,
		requiresApproval: Schema.Boolean,
		kind: Schema.Literal("capability"),
		hostCallIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
	}),
]);
export type AssistantToolCall = typeof AssistantToolCall.Type;
export const AssistantReasoningField = Schema.Literals(["reasoning", "reasoning_content"]);
export type AssistantReasoningField = typeof AssistantReasoningField.Type;
export const AssistantReasoningBlock = Schema.Union([
	strictStruct({ field: AssistantReasoningField, format: Schema.Literal("openai-compatible") }),
	strictStruct({ signature: Schema.String, format: Schema.Literal("anthropic") }),
	strictStruct({ data: Schema.String, format: Schema.Literal("anthropic-redacted") }),
	strictStruct({
		itemId: Schema.String,
		format: Schema.Literal("openai"),
		encryptedContent: Schema.NullOr(Schema.String),
	}),
]);
export type AssistantReasoningBlock = typeof AssistantReasoningBlock.Type;
export const AssistantCaptureRendering = Schema.Literals(["shown", "replaced", "omitted"]);
export type AssistantCaptureRendering = typeof AssistantCaptureRendering.Type;
export const AssistantReasoningReplay = strictStruct({
	binding: Schema.String,
	block: AssistantReasoningBlock,
	capture: Schema.NullOr(
		strictStruct({ sequence: Schema.Int, rendering: AssistantCaptureRendering }),
	),
});
export type AssistantReasoningReplay = typeof AssistantReasoningReplay.Type;
export const AssistantProviderApi = Schema.Literals(["openai", "openai-compatible", "anthropic"]);
export type AssistantProviderApi = typeof AssistantProviderApi.Type;
/** OpenAI serves its current models' tools only through the Responses API, which `openai` uses. */
export const requiresOpenAiApi = (api: AssistantProviderApi, baseUrl: string) =>
	api === "openai-compatible" && URL.parse(baseUrl)?.hostname === "api.openai.com";
export const AssistantPreviewCapturePart = strictStruct({
	pluginId: PluginId,
	captureId: PluginCaptureId,
	layout: PluginCaptureLayout,
	draftRevision: PluginDraftRevision,
	kind: Schema.Literal("preview-capture"),
});
export type AssistantPreviewCapturePart = typeof AssistantPreviewCapturePart.Type;
export const AssistantPluginPreviewPart = strictStruct({
	kind: Schema.Literal("plugin-preview"),
	...PluginDraftIdentity.fields,
});
export type AssistantPluginPreviewPart = typeof AssistantPluginPreviewPart.Type;
export const AssistantMessagePart = Schema.Union([
	strictStruct({ text: Schema.String, kind: Schema.Literal("text") }),
	strictStruct({ call: AssistantToolCall, kind: Schema.Literal("tool-call") }),
	strictStruct({ toolCallId: AssistantToolCallId, kind: Schema.Literal("tool-call-slot") }),
	strictStruct({
		text: Schema.String,
		kind: Schema.Literal("reasoning"),
		replay: Schema.NullOr(AssistantReasoningReplay),
	}),
	strictStruct({
		result: AgentToolResult,
		toolCallId: AssistantToolCallId,
		kind: Schema.Literal("tool-result"),
	}),
	strictStruct({
		revision: Schema.Int,
		toolCallId: AssistantToolCallId,
		kind: Schema.Literal("approval"),
		decision: AssistantApprovalDecision,
	}),
	AssistantPluginPreviewPart,
	AssistantPreviewCapturePart,
	strictStruct({ text: Schema.String, kind: Schema.Literal("instruction") }),
	strictStruct({
		summary: Schema.String,
		throughSequence: Schema.Int,
		kind: Schema.Literal("compaction"),
	}),
]);
export type AssistantMessagePart = typeof AssistantMessagePart.Type;
export const AssistantConversationStatus = Schema.Literals([
	"idle",
	"working",
	"awaiting-approval",
	"awaiting-input",
	"failed",
]);
export type AssistantConversationStatus = typeof AssistantConversationStatus.Type;
export const AssistantConversationTitle = Schema.Trim.check(Schema.isMinLength(1));
export const AssistantConversation = strictStruct({
	title: Schema.String,
	revision: Schema.Int,
	createdAt: Schema.String,
	updatedAt: Schema.String,
	id: AssistantConversationId,
});
export const AssistantMessage = strictStruct({
	round: Schema.Int,
	sequence: Schema.Int,
	id: AssistantMessageId,
	turnId: AssistantTurnId,
	createdAt: Schema.String,
	conversationId: AssistantConversationId,
	parts: Schema.Array(AssistantMessagePart),
	role: Schema.Literals(["user", "assistant", "tool"]),
});
export const AssistantTurnFailure = strictStruct({
	code: Schema.Literals([
		"provider-unavailable",
		"provider-failed",
		"request-limit",
		"tool-failed",
		"execution-failed",
	]),
});
export type AssistantTurnFailure = typeof AssistantTurnFailure.Type;
export const AssistantTurn = strictStruct({
	round: Schema.Int,
	id: AssistantTurnId,
	revision: Schema.Int,
	requestId: Schema.String,
	createdAt: Schema.String,
	status: AssistantTurnStatus,
	conversationId: AssistantConversationId,
	completedAt: Schema.NullOr(Schema.String),
	failure: Schema.NullOr(AssistantTurnFailure),
});
export const ASSISTANT_DEFAULT_MODEL_LIMITS = { contextWindow: 496_000, maxOutputTokens: 32_000 };
const AssistantTokenCount = Schema.Int.check(Schema.isGreaterThan(0));
export const assistantModelLimitsValid = (limits: {
	readonly contextWindow: number;
	readonly maxOutputTokens: number;
}) => limits.maxOutputTokens < limits.contextWindow;
export const RevokeAssistantConsentBody = strictStruct({
	conversationId: Schema.optional(AssistantConversationId),
});
export const AssistantProviderMetadata = strictStruct({
	baseUrl: HttpUrl,
	api: AssistantProviderApi,
	hasApiKey: Schema.Boolean,
	imageInput: Schema.Boolean,
	model: Schema.NonEmptyString,
	binding: Schema.NonEmptyString,
	contextWindow: AssistantTokenCount,
	maxOutputTokens: AssistantTokenCount,
	source: Schema.Literals(["instance", "user"]),
	consentId: Schema.NullOr(Schema.NonEmptyString),
	screenshotConversations: Schema.Array(Schema.String),
});
export const AssistantConversationResult = strictStruct({
	conversationId: AssistantConversationId,
});
export const RenameAssistantConversationBody = strictStruct({
	...AssistantConversationResult.fields,
	title: AssistantConversationTitle,
});
/** A message needs text, a capture, or both. */
export const SubmitAssistantTurnBody = strictStruct({
	requestId: Schema.NonEmptyString,
	text: Schema.optional(Schema.NonEmptyString),
	consentId: Schema.optional(Schema.NonEmptyString),
	approveScreenshots: Schema.optional(Schema.Boolean),
	approveBinding: Schema.optional(Schema.NonEmptyString),
	conversationId: Schema.optional(AssistantConversationId),
	capture: Schema.optional(strictStruct({ pluginId: PluginId, captureId: PluginCaptureId })),
}).check(Schema.makeFilter((body) => body.text !== undefined || body.capture !== undefined));
export const SubmitAssistantTurnResult = strictStruct({
	...AssistantConversationResult.fields,
	turnId: AssistantTurnId,
});
export const InterruptAssistantTurnBody = SubmitAssistantTurnResult;
export const DecideAssistantToolCallBody = strictStruct({
	revisionRequest: Schema.optionalKey(
		Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
	),
	...SubmitAssistantTurnResult.fields,
	toolCallId: AssistantToolCallId,
	decision: AssistantApprovalDecision,
	expectedRevision: Schema.Int.check(Schema.isGreaterThan(0)),
}).check(
	Schema.makeFilter((input) => input.revisionRequest === undefined || input.decision === "decline"),
);
export const AnswerAssistantQuestionBody = strictStruct({
	...SubmitAssistantTurnResult.fields,
	toolCallId: AssistantToolCallId,
	answers: Schema.Array(Schema.Trim.check(Schema.isMinLength(1))),
});
export const AssistantTodoInput = strictStruct({
	items: Schema.Array(
		strictStruct({
			content: Schema.NonEmptyString,
			status: Schema.Literals(["pending", "in_progress", "completed"]),
		}),
	),
});
const ASSISTANT_QUESTION_MAX_COUNT = 4;
export const AssistantQuestionInput = strictStruct({
	questions: Schema.Array(
		strictStruct({
			question: Schema.NonEmptyString,
			multiple: Schema.optional(Schema.NullOr(Schema.Boolean)),
			options: Schema.optional(Schema.NullOr(Schema.Array(Schema.NonEmptyString))),
		}),
	).check(Schema.isMinLength(1), Schema.isMaxLength(ASSISTANT_QUESTION_MAX_COUNT)),
});
export const ConfigureAssistantProviderBody = strictStruct({
	baseUrl: HttpUrl,
	api: AssistantProviderApi,
	imageInput: Schema.Boolean,
	model: Schema.NonEmptyString,
	apiKey: Schema.optional(Schema.NonEmptyString),
	contextWindow: Schema.optional(AssistantTokenCount),
	maxOutputTokens: Schema.optional(AssistantTokenCount),
});
export type AssistantTurn = typeof AssistantTurn.Type;

export type AssistantMessage = typeof AssistantMessage.Type;
export type AssistantTodoInput = typeof AssistantTodoInput.Type;
export type AssistantConversation = typeof AssistantConversation.Type;
export type AssistantQuestionInput = typeof AssistantQuestionInput.Type;
export type SubmitAssistantTurnBody = typeof SubmitAssistantTurnBody.Type;
export type AssistantProviderMetadata = typeof AssistantProviderMetadata.Type;
export type SubmitAssistantTurnResult = typeof SubmitAssistantTurnResult.Type;
export type InterruptAssistantTurnBody = typeof InterruptAssistantTurnBody.Type;
export type AssistantConversationResult = typeof AssistantConversationResult.Type;
export type DecideAssistantToolCallBody = typeof DecideAssistantToolCallBody.Type;
export type AnswerAssistantQuestionBody = typeof AnswerAssistantQuestionBody.Type;
export type ConfigureAssistantProviderBody = typeof ConfigureAssistantProviderBody.Type;
export type RenameAssistantConversationBody = typeof RenameAssistantConversationBody.Type;
export class AssistantError extends Schema.TaggedError<
	AssistantError,
	{ readonly brand: unique symbol }
>()("AssistantError", {
	reason: strictStruct({
		code: Schema.Literals([
			"conversation-not-found",
			"turn-not-found",
			"conversation-active",
			"request-conflict",
			"revision-stale",
			"tool-call-not-found",
			"decision-conflict",
			"answer-invalid",
			"turn-not-active",
			"provider-unavailable",
			"provider-invalid",
			"capture-not-found",
		]),
	}),
}) {}
