import { SetupChange } from "@ryot-io/contract/modules/applications/changes";
import {
	AssistantApprovalDecision,
	AssistantConversationStatus,
	AssistantMessagePart,
	AssistantPluginPreviewPart,
	AssistantPreviewCapturePart,
	AssistantQuestionInput,
	AssistantTodoInput,
	AssistantToolCall,
	type AssistantToolName,
	AssistantTurnFailure,
	AssistantTurnStatus,
} from "@ryot-io/contract/modules/assistant/schemas";
import type { PluginDraftIdentity } from "@ryot-io/contract/modules/plugins/drafts";
import type { PluginActivationReview } from "@ryot-io/contract/modules/plugins/schemas";
import {
	AssistantConversationId,
	AssistantMessageId,
	AssistantToolCallId,
	AssistantTurnId,
} from "@ryot-io/contract/schema/brands";
import { kernelCapabilityId } from "@ryot-io/contract/schema/capability";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { AgentToolResult } from "@ryot-io/contract/schema/tool-result";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	and,
	ascending,
	castBoolean,
	castText,
	column,
	countAll,
	defineRecipe,
	descending,
	eq,
	first,
	inArray,
	isNotNull,
	isNull,
	jsonArrayExists,
	jsonArrayFirst,
	jsonElement,
	jsonPath,
	literal,
	type Recipe,
	selectedAggregate,
	selectedField,
	selectedInclude,
	selectedOptionalRow,
	selectedRows,
	sumOf,
	table,
} from "@ryot-io/ryotql";
import { parameters } from "@ryot-io/ryotql/authoring";
import { Result, Schema } from "effect";

import { IsoDateString } from "./codecs";

const conversation = table("assistantConversation", "conversation");
const message = table("assistantMessage", "message");
const toolMessage = table("assistantMessage", "toolMessage");
const opening = table("assistantMessage", "opening");
const turn = table("assistantTurn", "turn");
const call = table("assistantToolCall", "call");
const inbox = table("assistantInbox", "inbox");
const usage = table("assistantUsage", "usage");
const conversationSelection = {
	title: selectedField(column(conversation, "title"), Schema.String),
	revision: selectedField(column(conversation, "revision"), Schema.Int),
	id: selectedField(column(conversation, "id"), AssistantConversationId),
	createdAt: selectedField(column(conversation, "createdAt"), IsoDateString),
	updatedAt: selectedField(column(conversation, "updatedAt"), IsoDateString),
	status: selectedField(column(conversation, "status"), AssistantConversationStatus),
};
const recentConversations = [
	descending(column(conversation, "updatedAt")),
	ascending(column(conversation, "id")),
] as const;

export const assistantConversationsRecipe = defineRecipe({
	map: ({ conversations }) => Result.succeed(conversations),
	queries: {
		conversations: selectedRows(conversation, {
			limit: 20,
			selection: conversationSelection,
			orderBy: [...recentConversations],
		}),
	},
});

export const assistantActivityRecipe = defineRecipe({
	map: ({ conversations }) => Result.succeed(conversations),
	queries: {
		conversations: selectedRows(conversation, {
			limit: 20,
			orderBy: [...recentConversations],
			selection: {
				id: conversationSelection.id,
				title: conversationSelection.title,
				status: conversationSelection.status,
			},
			where: inArray(column(conversation, "status"), [
				literal("working"),
				literal("awaiting-approval"),
				literal("awaiting-input"),
			]),
		}),
	},
});

const detail = parameters({
	fields: {
		conversationId: {
			type: "string",
			description: "Conversation ID",
			validation: { required: true },
			label: kernelMessage("recipe.parameter.conversation"),
		},
	},
});
const element = jsonElement();
const partOfKind = (kind: AssistantMessagePart["kind"]) =>
	eq(castText(jsonPath(element, "kind")), literal(kind));
const pluginPreview = jsonArrayFirst(column(toolMessage, "parts"), {
	select: element,
	orderBy: [ascending(literal(0))],
	where: partOfKind("plugin-preview"),
});
const roundOf = (from: typeof call) =>
	and(
		eq(column(from, "turnId"), column(message, "turnId")),
		eq(column(from, "round"), column(message, "round")),
		jsonArrayExists(column(message, "parts"), partOfKind("tool-call")),
	);
const callsOfKind = (kind: AssistantToolCall["kind"]) =>
	and(roundOf(call), eq(castText(jsonPath(column(call, "call"), "kind")), literal(kind)));
const resultValue = (field: string) => jsonPath(column(call, "result"), "value", field);
const callSelection = {
	id: selectedField(column(call, "id"), AssistantToolCallId),
	revision: selectedField(column(call, "revision"), Schema.Int),
	settled: selectedField(isNotNull(column(call, "result")), Schema.Boolean),
	decision: selectedField(column(call, "decision"), Schema.NullOr(AssistantApprovalDecision)),
};
const callOrder = [ascending(column(call, "position")), ascending(column(call, "id"))] as const;

export const assistantConversationRecipe = defineRecipe({
	parameters: detail.schema,
	queries: {
		conversation: selectedOptionalRow(conversation, {
			selection: conversationSelection,
			orderBy: [ascending(column(conversation, "id"))],
			where: eq(column(conversation, "id"), detail.value("conversationId")),
			include: {
				queued: selectedInclude(inbox, {
					limit: 20,
					orderBy: [ascending(column(inbox, "createdAt")), ascending(column(inbox, "id"))],
					where: and(
						eq(column(inbox, "conversationId"), column(conversation, "id")),
						isNull(column(inbox, "deliveredAt")),
					),
					selection: {
						id: selectedField(column(inbox, "id"), Schema.String),
						text: selectedField(column(inbox, "text"), Schema.String),
						turnId: selectedField(column(inbox, "turnId"), AssistantTurnId),
						capture: selectedField(
							column(inbox, "capture"),
							Schema.NullOr(AssistantPreviewCapturePart),
						),
					},
				}),
			},
		}),
		messages: selectedRows(message, {
			limit: 40,
			orderBy: [descending(column(message, "sequence")), descending(column(message, "id"))],
			where: and(
				eq(column(message, "conversationId"), detail.value("conversationId")),
				inArray(column(message, "role"), [literal("user"), literal("assistant")]),
			),
			selection: {
				id: selectedField(column(message, "id"), AssistantMessageId),
				sequence: selectedField(column(message, "sequence"), Schema.Int),
				turnId: selectedField(column(message, "turnId"), AssistantTurnId),
				parts: selectedField(column(message, "parts"), Schema.Array(AssistantMessagePart)),
				role: selectedField(column(message, "role"), Schema.Literals(["user", "assistant"])),
			},
			include: {
				approvals: selectedInclude(call, {
					limit: 100,
					orderBy: [...callOrder],
					where: callsOfKind("capability"),
					selection: {
						...callSelection,
						call: selectedField(column(call, "call"), AssistantToolCall),
						change: selectedField(resultValue("change"), Schema.NullOr(SetupChange)),
						error: selectedField(castText(resultValue("error")), Schema.NullOr(Schema.String)),
					},
				}),
				previews: selectedInclude(toolMessage, {
					limit: 100,
					where: and(roundOf(toolMessage), isNotNull(pluginPreview)),
					orderBy: [
						ascending(column(toolMessage, "sequence")),
						ascending(column(toolMessage, "id")),
					],
					selection: {
						part: selectedField(pluginPreview, AssistantPluginPreviewPart),
						id: selectedField(column(toolMessage, "id"), AssistantMessageId),
					},
				}),
				calls: selectedInclude(call, {
					limit: 100,
					orderBy: [...callOrder],
					where: callsOfKind("tool"),
					selection: {
						...callSelection,
						answers: selectedField(resultValue("answers"), Schema.NullOr(JsonValue)),
						error: selectedField(castText(resultValue("error")), Schema.NullOr(Schema.String)),
						status: selectedField(castText(resultValue("status")), Schema.NullOr(Schema.String)),
						declined: selectedField(
							castBoolean(resultValue("declined")),
							Schema.NullOr(Schema.Boolean),
						),
						interrupted: selectedField(
							castBoolean(resultValue("interrupted")),
							Schema.NullOr(Schema.Boolean),
						),
					},
				}),
				turn: selectedInclude(turn, {
					limit: 1,
					orderBy: [ascending(column(turn, "id"))],
					where: eq(column(turn, "id"), column(message, "turnId")),
					selection: {
						status: selectedField(column(turn, "status"), AssistantTurnStatus),
						createdAt: selectedField(column(turn, "createdAt"), IsoDateString),
						failure: selectedField(column(turn, "failure"), Schema.NullOr(AssistantTurnFailure)),
						completedAt: selectedField(column(turn, "completedAt"), Schema.NullOr(IsoDateString)),
						opening: selectedField(
							first(opening, {
								select: column(opening, "sequence"),
								orderBy: [ascending(column(opening, "sequence"))],
								where: eq(column(opening, "turnId"), column(turn, "id")),
							}),
							Schema.Int,
						),
					},
				}),
			},
		}),
	},
});

const toolResult = parameters({
	fields: {
		toolCallId: {
			type: "string",
			description: "Tool call ID",
			validation: { required: true },
			label: kernelMessage("recipe.parameter.id"),
		},
	},
});
export const assistantToolResultRecipe = defineRecipe({
	parameters: toolResult.schema,
	map: ({ result }) => Result.succeed(result?.value ?? null),
	queries: {
		result: selectedOptionalRow(call, {
			orderBy: [ascending(column(call, "id"))],
			where: eq(column(call, "id"), toolResult.value("toolCallId")),
			selection: { value: selectedField(column(call, "result"), Schema.NullOr(AgentToolResult)) },
		}),
	},
});

export type AssistantApprovalState = "pending" | "expired" | "approved" | "declined";
export const assistantUsageRecipe = defineRecipe({
	parameters: detail.schema,
	queries: {
		usage: selectedAggregate(usage, {
			where: eq(column(usage, "conversationId"), detail.value("conversationId")),
			measures: {
				requests: countAll,
				inputTokens: sumOf(column(usage, "inputTokens")),
				outputTokens: sumOf(column(usage, "outputTokens")),
				cacheReadTokens: sumOf(column(usage, "cacheReadTokens")),
				reasoningTokens: sumOf(column(usage, "reasoningTokens")),
				cacheWriteTokens: sumOf(column(usage, "cacheWriteTokens")),
			},
		}),
	},
});

export type AssistantConversationList = Recipe.Success<typeof assistantConversationsRecipe>;
export type AssistantConversationDetail = Recipe.Success<typeof assistantConversationRecipe>;
export type AssistantStepStatus = "done" | "failed" | "running" | "declined" | "interrupted";
export type AssistantCallRecord = { readonly turnId: AssistantTurnId } & Omit<
	AssistantMessageRecord["approvals"]["items"][number],
	"error"
>;
export type AssistantTranscriptStep =
	| { readonly id: string; readonly text: string; readonly kind: "reasoning" }
	| {
			readonly id: string;
			readonly kind: "tool";
			readonly arguments: JsonValue;
			readonly tool: AssistantToolName;
			readonly status: AssistantStepStatus;
			readonly resultStatus: null | string;
	  };
export type AssistantTranscriptTurn = {
	readonly prompt: string;
	readonly partial: boolean;
	readonly createdAt: string;
	readonly id: AssistantTurnId;
	readonly completedAt: null | string;
	readonly status: AssistantTurnStatus;
	readonly failure: null | AssistantTurnFailure;
	readonly queued: readonly AssistantQueuedMessage[];
	readonly entries: readonly AssistantTranscriptEntry[];
	readonly installedWithoutHome: null | {
		readonly reason: "failed" | "declined";
		readonly review: PluginActivationReview;
	};
};
export type AssistantTranscriptEntry =
	| { readonly id: string; readonly kind: "compaction" }
	| { readonly id: string; readonly text: string; readonly kind: "steer" }
	| { readonly id: string; readonly text: string; readonly kind: "reply" }
	| { readonly id: string; readonly kind: "todo"; readonly items: AssistantTodoInput["items"] }
	| { readonly id: string; readonly kind: "plugin-preview"; readonly identity: PluginDraftIdentity }
	| { readonly id: string; readonly kind: "capture"; readonly capture: AssistantPreviewCapturePart }
	| {
			readonly id: string;
			readonly kind: "steps";
			readonly steps: readonly AssistantTranscriptStep[];
	  }
	| {
			readonly id: string;
			readonly kind: "approval";
			readonly call: AssistantCallRecord;
			readonly state: AssistantApprovalState;
	  }
	| {
			readonly id: string;
			readonly kind: "question";
			readonly call: AssistantCallRecord;
			readonly answers: null | readonly string[];
			readonly state: "pending" | "expired" | "answered";
			readonly questions: AssistantQuestionInput["questions"];
	  };
type AssistantCallState = AssistantMessageRecord["calls"]["items"][number];
type AssistantMessageRecord = AssistantConversationDetail["messages"]["items"][number];
type AssistantQueuedMessage = NonNullable<
	AssistantConversationDetail["conversation"]
>["queued"]["items"][number];

const activeTurnStatuses: ReadonlySet<AssistantTurnStatus> = new Set([
	"queued",
	"running",
	"awaiting-input",
	"awaiting-approval",
]);
export const isActiveAssistantTurn = (status: AssistantTurnStatus) =>
	activeTurnStatuses.has(status);

const isQuestionAnswers = Schema.is(Schema.Array(Schema.Struct({ answer: Schema.String })));

const stepStatus = (state: AssistantCallState, active: boolean): AssistantStepStatus => {
	if (!state.settled) {
		return active ? "running" : "interrupted";
	}
	if (state.interrupted === true) {
		return "interrupted";
	}
	if (state.declined === true) {
		return "declined";
	}
	return state.error === null ? "done" : "failed";
};

const arrangeHomeId = kernelCapabilityId("application.apply");

const homeOutcome = (approval: AssistantMessageRecord["approvals"]["items"][number]) => {
	if (approval.decision === "decline") {
		return "declined" as const;
	}
	if (!approval.settled) {
		return null;
	}
	return approval.error === null ? ("placed" as const) : ("failed" as const);
};

const approvalState = (
	record: AssistantCallRecord,
	status: AssistantTurnStatus,
): AssistantApprovalState => {
	if (record.decision === "approve") {
		return "approved";
	}
	if (record.decision === "decline") {
		return "declined";
	}
	return !record.settled && status === "awaiting-approval" ? "pending" : "expired";
};

const projectTurn = (
	id: AssistantTurnId,
	messages: readonly AssistantMessageRecord[],
	progress: AssistantMessageRecord["turn"]["items"][number],
	queued: readonly AssistantQueuedMessage[],
): AssistantTranscriptTurn => {
	const active = isActiveAssistantTurn(progress.status);
	const latestTodo = messages
		.flatMap((item) =>
			item.parts.flatMap((part) =>
				part.kind === "tool-call" && part.call.kind === "tool" && part.call.tool === "todo"
					? [part.call.id]
					: [],
			),
		)
		.at(-1);
	const entries: AssistantTranscriptEntry[] = [];
	const install: { home: ReturnType<typeof homeOutcome>; review: null | PluginActivationReview } = {
		home: null,
		review: null,
	};
	let steps: AssistantTranscriptStep[] = [];
	const closeSteps = () => {
		const [opener] = steps;
		if (opener !== undefined) {
			entries.push({ steps, kind: "steps", id: `steps:${opener.id}` });
			steps = [];
		}
	};
	const pushApproval = (record: AssistantCallRecord) => {
		closeSteps();
		entries.push({
			call: record,
			id: record.id,
			kind: "approval",
			state: approvalState(record, progress.status),
		});
	};
	let prompt = "";
	for (const item of messages) {
		if (item.role === "user") {
			for (const [index, part] of item.parts.entries()) {
				const entryId = `${item.id}:${index}`;
				if (part.kind === "text" && item.sequence === progress.opening) {
					prompt = part.text;
				} else if (part.kind === "text") {
					closeSteps();
					entries.push({ id: entryId, kind: "steer", text: part.text });
				} else if (part.kind === "preview-capture") {
					closeSteps();
					entries.push({ id: entryId, capture: part, kind: "capture" });
				}
			}
			continue;
		}
		const states = new Map(item.calls.items.map((state) => [state.id, state]));
		item.parts.forEach((part, index) => {
			const entryId = `${item.id}:${index}`;
			if (part.kind === "text" && part.text.trim() !== "") {
				closeSteps();
				entries.push({ id: entryId, kind: "reply", text: part.text });
			} else if (part.kind === "reasoning" && part.text.trim() !== "") {
				steps.push({ id: entryId, text: part.text, kind: "reasoning" });
			} else if (part.kind === "compaction") {
				closeSteps();
				entries.push({ id: entryId, kind: "compaction" });
			} else if (part.kind === "plugin-preview") {
				const { kind: _kind, ...identity } = part;
				closeSteps();
				entries.push({ identity, id: entryId, kind: "plugin-preview" });
			} else if (part.kind === "tool-call" && part.call.kind === "tool") {
				const state = states.get(part.call.id);
				if (state === undefined) {
					return;
				}
				const { tool, arguments: input } = part.call;
				const record: AssistantCallRecord = {
					change: null,
					id: state.id,
					call: part.call,
					turnId: item.turnId,
					settled: state.settled,
					revision: state.revision,
					decision: state.decision,
				};
				if (tool === "todo" && Schema.is(AssistantTodoInput)(input)) {
					if (state.id === latestTodo) {
						closeSteps();
						entries.push({ kind: "todo", id: state.id, items: input.items });
					}
					return;
				}
				if (tool === "question" && Schema.is(AssistantQuestionInput)(input)) {
					const answers = isQuestionAnswers(state.answers)
						? state.answers.map(({ answer }) => answer)
						: null;
					let questionState: "pending" | "expired" | "answered" = "expired";
					if (answers !== null) {
						questionState = "answered";
					} else if (!state.settled && progress.status === "awaiting-input") {
						questionState = "pending";
					}
					closeSteps();
					entries.push({
						answers,
						call: record,
						id: state.id,
						kind: "question",
						state: questionState,
						questions: input.questions,
					});
					return;
				}
				if (part.call.requiresApproval) {
					pushApproval(record);
					if (
						part.call.review !== undefined &&
						state.decision === "approve" &&
						stepStatus(state, active) === "done"
					) {
						install.review = part.call.review;
						install.home = null;
					}
				} else {
					steps.push({
						tool,
						kind: "tool",
						id: state.id,
						arguments: input,
						resultStatus: state.status,
						status: stepStatus(state, active),
					});
				}
				for (const child of item.approvals.items) {
					if (child.call.kind === "capability" && child.call.parentId === state.id) {
						const { error: _error, ...approval } = child;
						pushApproval({ ...approval, turnId: item.turnId });
						if (install.review !== null && child.call.capability.id === arrangeHomeId) {
							install.home = homeOutcome(child);
						}
					}
				}
			}
		});
		for (const preview of item.previews.items) {
			const { kind: _kind, ...identity } = preview.part;
			closeSteps();
			entries.push({ identity, id: preview.id, kind: "plugin-preview" });
		}
	}
	closeSteps();
	return {
		id,
		prompt,
		queued,
		entries,
		status: progress.status,
		failure: progress.failure,
		createdAt: progress.createdAt,
		completedAt: progress.completedAt,
		partial: messages[0]?.sequence !== progress.opening,
		installedWithoutHome:
			!active &&
			install.review !== null &&
			(install.home === "failed" || install.home === "declined")
				? { reason: install.home, review: install.review }
				: null,
	};
};

export const projectAssistantTranscript = (
	pages: readonly AssistantConversationDetail[],
): readonly AssistantTranscriptTurn[] => {
	const loaded = new Map(
		pages.flatMap((page) => page.messages.items).map((item) => [item.id, item] as const),
	);
	const turns = new Map<AssistantTurnId, AssistantMessageRecord[]>();
	for (const item of [...loaded.values()].sort((left, right) => left.sequence - right.sequence)) {
		const messages = turns.get(item.turnId);
		if (messages === undefined) {
			turns.set(item.turnId, [item]);
		} else {
			messages.push(item);
		}
	}
	const queued = pages[0]?.conversation?.queued.items ?? [];
	return [...turns.entries()].flatMap(([turnId, messages]) => {
		const progress = messages.at(-1)?.turn.items[0];
		return progress === undefined
			? []
			: [
					projectTurn(
						turnId,
						messages,
						progress,
						queued.filter((item) => item.turnId === turnId),
					),
				];
	});
};
