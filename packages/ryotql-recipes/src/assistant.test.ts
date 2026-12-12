import { describe, expect, it } from "bun:test";

import type {
	AssistantMessagePart,
	AssistantToolCall,
} from "@ryot-io/contract/modules/assistant/schemas";
import {
	AssistantMessageId,
	AssistantToolCallId,
	AssistantTurnId,
	PluginCaptureId,
	PluginId,
	PluginRevisionId,
} from "@ryot-io/contract/schema/brands";
import { CapabilityId } from "@ryot-io/contract/schema/capability";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { AgentToolResult } from "@ryot-io/contract/schema/tool-result";

import {
	type AssistantCallRecord,
	type AssistantTurnRecord,
	projectAssistantTurn,
} from "./assistant";

const turnId = AssistantTurnId.make("turn");
const pageInfo = { limit: 400, hasMore: false };
const ok = (value: JsonValue): AgentToolResult => ({ value, truncated: false });
const tool = (
	id: string,
	name: "search" | "execute" | "plugin_activate",
	requiresApproval = false,
): AssistantToolCall => ({
	tool: name,
	kind: "tool",
	requiresApproval,
	arguments: { id },
	modelCallId: `model-${id}`,
	id: AssistantToolCallId.make(id),
});
const record = (
	call: AssistantToolCall,
	result: null | AgentToolResult,
	decision: AssistantCallRecord["decision"] = null,
): AssistantCallRecord => ({ call, result, turnId, decision, revision: 1, id: call.id });
const message = (
	id: string,
	role: "user" | "tool" | "assistant",
	parts: readonly AssistantMessagePart[],
) => ({ role, parts, sequence: 0, id: AssistantMessageId.make(id) });
const turn = (
	status: AssistantTurnRecord["status"],
	messages: AssistantTurnRecord["messages"]["items"],
	calls: readonly AssistantCallRecord[],
): AssistantTurnRecord => ({
	status,
	round: 1,
	id: turnId,
	revision: 1,
	failure: null,
	completedAt: null,
	requestId: "request",
	text: "Delete my old page",
	calls: { pageInfo, items: calls },
	createdAt: "2026-11-13T10:00:00.000Z",
	messages: { pageInfo, items: messages },
	queued: { pageInfo, items: [{ id: "queued", capture: null, text: "Also add sleep" }] },
});

const local = (id: string, name: "todo" | "question", input: JsonValue): AssistantToolCall => ({
	tool: name,
	kind: "tool",
	arguments: input,
	requiresApproval: false,
	modelCallId: `model-${id}`,
	id: AssistantToolCallId.make(id),
});

const capture = (captureId: string) => ({
	draftRevision: 2,
	layout: "full" as const,
	kind: "preview-capture" as const,
	pluginId: PluginId.make("plugin"),
	captureId: PluginCaptureId.make(captureId),
});

describe("projectAssistantTurn", () => {
	it("groups consecutive steps, orders replies, and places writes after the step that requested them", () => {
		const search = tool("search", "search");
		const execute = tool("execute", "execute");
		const write = {
			hostCallIndex: 0,
			parentId: execute.id,
			requiresApproval: true,
			kind: "capability" as const,
			arguments: { savedViewId: "view" },
			id: AssistantToolCallId.make("execute:write:0"),
			capability: {
				input: { type: "object" },
				title: "Delete saved view",
				output: { type: "object" },
				source: { kind: "kernel" as const },
				description: "Delete a custom saved view",
				id: CapabilityId.make("kernel:saved-views.delete"),
				hints: { readOnly: false, idempotent: false, destructive: true },
			},
		};
		const projected = projectAssistantTurn(
			turn(
				"awaiting-approval",
				[
					message("prompt", "user", [{ kind: "text", text: "Delete my old page" }]),
					message("round-1", "assistant", [
						{ kind: "text", text: "Looking for the page." },
						{ kind: "reasoning", field: "reasoning", text: "Find pages first" },
						{ call: search, kind: "tool-call" },
					]),
					message("result-1", "tool", [
						{ kind: "tool-result", toolCallId: search.id, result: ok({ items: [] }) },
					]),
					message("round-2-text", "assistant", [{ text: "  ", kind: "text" }]),
					message("round-2", "assistant", [{ call: execute, kind: "tool-call" }]),
				],
				[record(search, ok({ items: [] })), record(execute, null), record(write, null)],
			),
		);
		expect(projected.prompt).toBe("Delete my old page");
		expect(projected.entries.map((entry) => entry.kind)).toEqual(["reply", "steps", "approval"]);
		const [, steps, approval] = projected.entries;
		expect(steps).toMatchObject({
			kind: "steps",
			steps: [
				{ kind: "reasoning", text: "Find pages first" },
				{ kind: "tool", tool: "search", status: "done" },
				{ kind: "tool", tool: "execute", status: "running" },
			],
		});
		expect(approval).toMatchObject({ state: "pending", call: { id: write.id } });
	});

	it("derives step and approval outcomes from results, decisions and the turn status", () => {
		const failed = tool("failed", "search");
		const declined = tool("declined", "plugin_activate", true);
		const unfinished = tool("unfinished", "search");
		const checked = tool("checked", "plugin_activate");
		const activate = tool("activate", "plugin_activate", true);
		const projected = projectAssistantTurn(
			turn(
				"interrupted",
				[
					message("round", "assistant", [
						{ call: failed, kind: "tool-call" },
						{ call: declined, kind: "tool-call" },
						{ call: unfinished, kind: "tool-call" },
						{ call: checked, kind: "tool-call" },
						{ call: activate, kind: "tool-call" },
					]),
					message("preview", "tool", [
						{
							draftRevision: 3,
							kind: "plugin-preview",
							pluginId: PluginId.make("plugin"),
							revisionId: PluginRevisionId.make("revision"),
						},
					]),
				],
				[
					record(failed, ok({ error: "tool-failed" })),
					record(declined, ok({ declined: true }), "decline"),
					record(unfinished, ok({ interrupted: true })),
					record(checked, ok({ untried: [], status: "untried" })),
					record(activate, null),
				],
			),
		);
		expect(projected.entries).toMatchObject([
			{ kind: "steps", steps: [{ status: "failed", resultStatus: null }] },
			{ kind: "approval", state: "declined" },
			{
				kind: "steps",
				steps: [
					{ resultStatus: null, status: "interrupted" },
					{ status: "done", resultStatus: "untried" },
				],
			},
			{ kind: "approval", state: "expired" },
			{
				kind: "plugin-preview",
				identity: { draftRevision: 3, pluginId: "plugin", revisionId: "revision" },
			},
		]);
	});

	it("marks turns whose messages or calls exceed one page as partial", () => {
		const projected = projectAssistantTurn({
			...turn("completed", [], []),
			calls: { items: [], pageInfo: { limit: 400, hasMore: true } },
		});
		expect(projected.partial).toBe(true);
		expect(projected.entries).toEqual([]);
	});

	it("shows only the latest plan and question answers by state", () => {
		const firstPlan = local("plan-1", "todo", { items: [{ content: "Look", status: "pending" }] });
		const items = [{ content: "Look", status: "completed" }] as const;
		const latestPlan = local("plan-2", "todo", { items });
		const questions = [{ question: "Which layout?", options: ["Grid", "List"] }];
		const asked = local("ask", "question", { questions });
		const parts: AssistantMessagePart[] = [firstPlan, latestPlan, asked].map((call) => ({
			call,
			kind: "tool-call",
		}));
		const project = (status: AssistantTurnRecord["status"], answer: null | AgentToolResult) =>
			projectAssistantTurn(
				turn(
					status,
					[message("calls", "assistant", parts)],
					[
						record(firstPlan, ok({ updated: true })),
						record(latestPlan, ok({ updated: true })),
						record(asked, answer),
					],
				),
			).entries.map((entry) => {
				if (entry.kind !== "question") {
					return entry;
				}
				const { call: _call, ...shown } = entry;
				return shown;
			});
		expect(project("awaiting-input", null)).toEqual([
			{ items, id: "plan-2", kind: "todo" },
			{ questions, id: "ask", answers: null, kind: "question", state: "pending" },
		]);
		expect(
			project("completed", ok({ answers: [{ answer: "Grid", question: "Which layout?" }] }))[1],
		).toEqual({ questions, id: "ask", kind: "question", answers: ["Grid"], state: "answered" });
		expect(project("interrupted", ok({ interrupted: true }))[1]).toMatchObject({
			answers: null,
			state: "expired",
		});
	});

	it("shows messages delivered mid-turn after the prompt and lists queued ones", () => {
		const projected = projectAssistantTurn(
			turn(
				"running",
				[
					message("prompt", "user", [{ kind: "text", text: "Build a page" }]),
					message("reply", "assistant", [{ kind: "text", text: "Starting." }]),
					message("steer", "user", [{ kind: "text", text: "Use a dark theme" }]),
					message("next", "user", [{ text: "Continue.", kind: "instruction" }]),
				],
				[],
			),
		);
		expect(projected.entries).toEqual([
			{ id: "reply:0", kind: "reply", text: "Starting." },
			{ id: "steer:0", kind: "steer", text: "Use a dark theme" },
		]);
		expect(projected.queued).toEqual([{ id: "queued", capture: null, text: "Also add sleep" }]);
	});

	it("shows captures sent with the prompt or alone, and a later message as a steer", () => {
		const projected = projectAssistantTurn(
			turn(
				"running",
				[
					message("prompt", "user", [capture("first")]),
					message("steer", "user", [{ kind: "text", text: "And this" }, capture("second")]),
				],
				[],
			),
		);
		expect(projected.entries).toEqual([
			{ id: "prompt:0", kind: "capture", capture: capture("first") },
			{ id: "steer:0", kind: "steer", text: "And this" },
			{ id: "steer:1", kind: "capture", capture: capture("second") },
		]);
	});

	it("keeps the first steer of a turn whose restored prompt lost its capture", () => {
		const projected = projectAssistantTurn(
			turn(
				"running",
				[
					message("prompt", "user", []),
					message("steer", "user", [{ kind: "text", text: "And this" }]),
				],
				[],
			),
		);
		expect(projected.entries).toEqual([{ id: "steer:0", kind: "steer", text: "And this" }]);
	});
});
