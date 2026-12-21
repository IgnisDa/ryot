import type {
	AssistantApprovalDecision,
	AssistantMessage,
	AssistantMessagePart,
	AssistantPreviewCapturePart,
	AssistantProviderApi,
	AssistantToolCall,
	AssistantTurnFailure,
	AssistantTurnStatus,
	AssistantUsagePurpose,
} from "@ryot-io/contract/modules/assistant/schemas";
import type { AgentToolResult } from "@ryot-io/contract/schema/tool-result";
import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	foreignKey,
	index,
	integer,
	jsonb,
	snakeCase,
	text,
	unique,
	uniqueIndex,
} from "drizzle-orm/pg-core";

import type { SubkeyCiphertext } from "#platform/config/plugin-config-encryption";

import { user } from "./auth";
import { timestamptz, updatedAtColumn } from "./timestamps";

export const assistantConsent = snakeCase.table("assistant_consent", {
	id: text().notNull(),
	binding: text().notNull(),
	userId: text()
		.primaryKey()
		.references(() => user.id, { onDelete: "cascade" }),
});
export const assistantConversation = snakeCase.table(
	"assistant_conversation",
	{
		id: text().primaryKey(),
		title: text().notNull(),
		screenshotConsent: text(),
		updatedAt: updatedAtColumn(),
		revision: integer().notNull().default(1),
		nextSequence: integer().notNull().default(1),
		createdAt: timestamptz().notNull().defaultNow(),
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
	},
	(t) => [unique().on(t.id, t.userId)],
);
export const assistantTurn = snakeCase.table(
	"assistant_turn",
	{
		consentId: text(),
		text: text().notNull(),
		id: text().primaryKey(),
		userId: text().notNull(),
		completedAt: timestamptz(),
		requestId: text().notNull(),
		conversationId: text().notNull(),
		round: integer().notNull().default(0),
		revision: integer().notNull().default(1),
		failure: jsonb().$type<AssistantTurnFailure>(),
		createdAt: timestamptz().notNull().defaultNow(),
		status: text().$type<AssistantTurnStatus>().notNull().default("queued"),
	},
	(t) => [
		foreignKey({
			columns: [t.conversationId, t.userId],
			foreignColumns: [assistantConversation.id, assistantConversation.userId],
		}).onDelete("cascade"),
		unique().on(t.userId, t.requestId),
		unique().on(t.id, t.conversationId, t.userId),
		index("assistant_turn_conversation_created_idx").on(t.conversationId, t.createdAt),
		uniqueIndex("assistant_turn_active_unique")
			.on(t.conversationId)
			.where(sql`${t.status} in ('queued', 'running', 'awaiting-approval', 'awaiting-input')`),
		check(
			"assistant_turn_status",
			sql`${t.status} in ('queued', 'running', 'awaiting-approval', 'awaiting-input', 'completed', 'failed', 'interrupted')`,
		),
	],
);
export const assistantMessage = snakeCase.table(
	"assistant_message",
	{
		id: text().primaryKey(),
		turnId: text().notNull(),
		userId: text().notNull(),
		round: integer().notNull(),
		sequence: integer().notNull(),
		conversationId: text().notNull(),
		createdAt: timestamptz().notNull().defaultNow(),
		role: text().$type<AssistantMessage["role"]>().notNull(),
		parts: jsonb().$type<readonly AssistantMessagePart[]>().notNull(),
	},
	(t) => [
		unique().on(t.conversationId, t.sequence),
		index("assistant_message_turn_sequence_idx").on(t.turnId, t.sequence),
		foreignKey({
			columns: [t.turnId, t.conversationId, t.userId],
			foreignColumns: [assistantTurn.id, assistantTurn.conversationId, assistantTurn.userId],
		}).onDelete("cascade"),
	],
);
export const assistantToolCall = snakeCase.table(
	"assistant_tool_call",
	{
		id: text().primaryKey(),
		turnId: text().notNull(),
		userId: text().notNull(),
		decidedAt: timestamptz(),
		round: integer().notNull(),
		completedAt: timestamptz(),
		position: integer().notNull(),
		conversationId: text().notNull(),
		revision: integer().notNull().default(1),
		result: jsonb().$type<AgentToolResult>(),
		createdAt: timestamptz().notNull().defaultNow(),
		call: jsonb().$type<AssistantToolCall>().notNull(),
		decision: text().$type<AssistantApprovalDecision>(),
	},
	(t) => [
		unique().on(t.turnId, t.round, t.position),
		foreignKey({
			columns: [t.turnId, t.conversationId, t.userId],
			foreignColumns: [assistantTurn.id, assistantTurn.conversationId, assistantTurn.userId],
		}).onDelete("cascade"),
	],
);
export const assistantInbox = snakeCase.table(
	"assistant_inbox",
	{
		text: text().notNull(),
		id: text().primaryKey(),
		turnId: text().notNull(),
		userId: text().notNull(),
		deliveredAt: timestamptz(),
		requestId: text().notNull(),
		conversationId: text().notNull(),
		createdAt: timestamptz().notNull().defaultNow(),
		capture: jsonb().$type<AssistantPreviewCapturePart>(),
	},
	(t) => [
		unique().on(t.userId, t.requestId),
		index("assistant_inbox_turn_idx").on(t.turnId),
		foreignKey({
			columns: [t.turnId, t.conversationId, t.userId],
			foreignColumns: [assistantTurn.id, assistantTurn.conversationId, assistantTurn.userId],
		}).onDelete("cascade"),
	],
);
export const assistantToolOutput = snakeCase.table(
	"assistant_tool_output",
	{
		text: text().notNull(),
		id: text().primaryKey(),
		turnId: text().notNull(),
		userId: text().notNull(),
		conversationId: text().notNull(),
		createdAt: timestamptz().notNull().defaultNow(),
	},
	(t) => [
		index("assistant_tool_output_turn_idx").on(t.turnId),
		foreignKey({
			columns: [t.turnId, t.conversationId, t.userId],
			foreignColumns: [assistantTurn.id, assistantTurn.conversationId, assistantTurn.userId],
		}).onDelete("cascade"),
	],
);
export const assistantUsage = snakeCase.table(
	"assistant_usage",
	{
		images: integer(),
		id: text().primaryKey(),
		model: text().notNull(),
		outputTokens: integer(),
		turnId: text().notNull(),
		userId: text().notNull(),
		round: integer().notNull(),
		cacheReadTokens: integer(),
		reasoningTokens: integer(),
		cacheWriteTokens: integer(),
		promptCharacters: integer(),
		conversationId: text().notNull(),
		inputTokens: integer().notNull(),
		createdAt: timestamptz().notNull().defaultNow(),
		purpose: text().$type<AssistantUsagePurpose>().notNull(),
	},
	(t) => [
		index("assistant_usage_conversation_created_idx").on(t.conversationId, t.createdAt),
		check("assistant_usage_purpose", sql`${t.purpose} in ('round', 'summary')`),
		foreignKey({
			columns: [t.turnId, t.conversationId, t.userId],
			foreignColumns: [assistantTurn.id, assistantTurn.conversationId, assistantTurn.userId],
		}).onDelete("cascade"),
	],
);
export const assistantProvider = snakeCase.table(
	"assistant_provider",
	{
		model: text().notNull(),
		contextWindow: integer(),
		baseUrl: text().notNull(),
		maxOutputTokens: integer(),
		updatedAt: updatedAtColumn(),
		imageInput: boolean().notNull().default(false),
		createdAt: timestamptz().notNull().defaultNow(),
		encryptedApiKey: jsonb().$type<SubkeyCiphertext>(),
		api: text().$type<AssistantProviderApi>().notNull(),
		userId: text()
			.primaryKey()
			.references(() => user.id, { onDelete: "cascade" }),
	},
	(t) => [
		check("assistant_provider_api", sql`${t.api} in ('openai', 'openai-compatible', 'anthropic')`),
	],
);
