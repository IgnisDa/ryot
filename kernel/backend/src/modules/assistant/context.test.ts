import { expect, it } from "bun:test";

import type {
	AssistantMessage,
	AssistantReasoningReplay,
} from "@ryot-io/contract/modules/assistant/schemas";
import { agentTools } from "@ryot-io/contract/schema/agent-tool";
import {
	AssistantToolCallId,
	AssistantTurnId,
	PluginCaptureId,
	PluginId,
} from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";

import { truncateJsonResult } from "#platform/tool-result";

import {
	activeHistory,
	type AssistantReplayContext,
	compactionSplit,
	compactionThreshold,
	estimatePromptTokens,
	estimateTokens,
	measuredTextTokens,
	messageGroups,
	newestCapture,
	replayableHistory,
} from "./context";

type Message = Pick<AssistantMessage, "role" | "parts" | "turnId" | "sequence">;

let sequence = 0;
const message = (turnId: string, role: Message["role"], parts: Message["parts"]): Message => {
	sequence += 1;
	return { role, parts, sequence, turnId: AssistantTurnId.make(turnId) };
};
const reasoningPart = (
	block: AssistantReasoningReplay["block"],
	replay: Partial<Omit<AssistantReasoningReplay, "block">> = {},
) =>
	({
		kind: "reasoning",
		text: "Look it up.",
		replay: { block, capture: null, binding: "bound", ...replay },
	}) as const;
const openAiReasoning = reasoningPart({ field: "reasoning", format: "openai-compatible" });
const anthropicReasoning = reasoningPart({ signature: "signed", format: "anthropic" });
const replay = (
	messages: readonly Message[],
	context: Partial<AssistantReplayContext> = {},
	compactedAt = -1,
) =>
	replayableHistory(
		{ messages, compactedAt },
		{ image: null, binding: "bound", api: "anthropic", turnId: "current", ...context },
	);
const toolExchange = (turnId: string, reasoning: Message["parts"][number] = openAiReasoning) => {
	const toolCallId = AssistantToolCallId.make(`${turnId}:call`);
	return [
		message(turnId, "assistant", [
			reasoning,
			{ kind: "text", text: `Checking for ${turnId}.` },
			{
				kind: "tool-call",
				call: {
					kind: "tool",
					arguments: {},
					id: toolCallId,
					modelCallId: "model",
					requiresApproval: false,
					tool: agentTools.search.name,
				},
			},
		]),
		message(turnId, "tool", [
			{ toolCallId, kind: "tool-result", result: truncateJsonResult({ found: true }) },
		]),
	];
};

it("replays every turn's tool traffic but only the current turn's reasoning", () => {
	const earlier = [
		message("earlier", "user", [{ kind: "text", text: "Earlier question" }]),
		...toolExchange("earlier"),
	];
	const current = toolExchange("current");
	const [question, call, result] = earlier;
	assert(question && call && result);
	expect(replay([...earlier, ...current], { api: "openai-compatible" })).toEqual([
		question,
		{ ...call, parts: call.parts.filter((part) => part.kind !== "reasoning") },
		result,
		...current,
	]);
});

it("starts the model-visible history at the latest compaction summary", () => {
	const older = [
		message("old", "user", [{ kind: "text", text: "Old question" }]),
		...toolExchange("old"),
	];
	const kept = message("old", "assistant", [{ kind: "text", text: "Kept verbatim" }]);
	const first = message("old", "assistant", [
		{ kind: "compaction", summary: "First summary", throughSequence: older[0]?.sequence ?? 0 },
	]);
	const latest = message("current", "assistant", [
		{ kind: "compaction", summary: "Latest summary", throughSequence: older.at(-1)?.sequence ?? 0 },
	]);
	const question = message("current", "user", [{ kind: "text", text: "Next question" }]);
	const history = activeHistory([...older, kept, first, latest, question]);
	expect(history).toEqual({
		summary: "Latest summary",
		messages: [kept, question],
		compactedAt: latest.sequence,
	});
});

const stripped = (item: Message): Message => ({
	...item,
	parts: item.parts.filter((part) => part.kind !== "reasoning"),
});

it("replays Anthropic reasoning of every turn made against the same prompt, after the latest compaction", () => {
	const question = message("earlier", "user", [{ kind: "text", text: "Earlier question" }]);
	const [call, result] = toolExchange("earlier", anthropicReasoning);
	const current = toolExchange("current", anthropicReasoning);
	const foreign = toolExchange("current", openAiReasoning);
	const rebound = toolExchange(
		"current",
		reasoningPart(anthropicReasoning.replay.block, { binding: "old" }),
	);
	assert(call && result);
	expect(replay([question, call, result, ...current, ...foreign, ...rebound])).toEqual([
		question,
		call,
		result,
		...current,
		...foreign.map(stripped),
		...rebound.map(stripped),
	]);
	expect(replay([question, call, result, ...current], {}, result.sequence)).toEqual([
		question,
		stripped(call),
		result,
		...current,
	]);
});

it("drops reasoning made while a capture before it rendered differently", () => {
	const [call, result] = toolExchange("current", anthropicReasoning);
	const first = message("current", "user", [capture("first")]);
	const shown = { rendering: "shown", sequence: first.sequence } as const;
	const [after, afterResult] = toolExchange(
		"current",
		reasoningPart(anthropicReasoning.replay.block, { capture: shown }),
	);
	assert(call && result && after && afterResult);
	const history = [call, result, first, after, afterResult];
	const image = { captureId: "first", data: new Uint8Array([0xff]) };
	expect(replay(history, { image })).toEqual(history);
	expect(replay(history, { image: { data: null, captureId: "first" } })).toEqual([
		call,
		result,
		first,
		stripped(after),
		afterResult,
	]);
	const second = message("current", "user", [capture("second")]);
	expect(replay([...history, second], { image: { ...image, captureId: "second" } })).toEqual([
		call,
		result,
		first,
		stripped(after),
		afterResult,
		second,
	]);
	const [captioned, captionedResult] = toolExchange(
		"current",
		reasoningPart(anthropicReasoning.replay.block, { capture: { ...shown, rendering: "omitted" } }),
	);
	assert(captioned && captionedResult);
	expect(replay([call, result, first, captioned, captionedResult, second])).toEqual([
		call,
		result,
		first,
		captioned,
		captionedResult,
		second,
	]);
});

const tokens = (messages: readonly Message[]) =>
	estimateTokens(JSON.stringify(messages.map(({ parts }) => parts)).length, null);

it("splits older groups for compaction without separating calls from their results", () => {
	const question = message("turn", "user", [{ kind: "text", text: "Question" }]);
	const exchange = toolExchange("turn");
	const answer = message("turn", "assistant", [{ kind: "text", text: "x".repeat(400) }]);
	const history = [question, ...exchange, answer];
	expect(messageGroups(history)).toEqual([[question], exchange, [answer]]);
	expect(compactionSplit(history, tokens, 200)).toEqual([[question], exchange]);
	expect(compactionSplit([answer], tokens, 1)).toBeNull();
});

it("calibrates estimates by the provider's measured tokens per character", () => {
	expect(estimateTokens(700, null)).toBe(200);
	expect(estimateTokens(700, { tokens: 300, characters: 600 })).toBe(350);
	expect(compactionThreshold(496_000)).toBe(421_600);
	expect(compactionThreshold(64_000)).toBe(48_000);
});

it("counts each image at a fixed cost outside the measured ratio and the stored measurement", () => {
	const measurement = { tokens: 300, characters: 600 };
	expect(estimatePromptTokens({ images: 0, characters: 700 }, measurement)).toBe(350);
	expect(estimatePromptTokens({ images: 1, characters: 700 }, measurement)).toBe(1_950);
	expect(measuredTextTokens(2_000, 1)).toBe(400);
	expect(measuredTextTokens(2_000, 0)).toBe(2_000);
	expect(measuredTextTokens(1_600, 1)).toBeNull();
});

const capture = (captureId: string) => ({
	draftRevision: 1,
	layout: "full" as const,
	kind: "preview-capture" as const,
	pluginId: PluginId.make("plugin"),
	captureId: PluginCaptureId.make(captureId),
});

it("finds the newest capture across the history", () => {
	const newest = capture("newest");
	expect(newestCapture([message("turn", "user", [{ text: "Hi", kind: "text" }])])).toBeUndefined();
	expect(
		newestCapture([
			message("turn", "user", [capture("older")]),
			message("turn", "user", [{ kind: "text", text: "Better?" }, newest]),
			message("turn", "assistant", [{ kind: "text", text: "Yes." }]),
		]),
	).toBe(newest);
});
