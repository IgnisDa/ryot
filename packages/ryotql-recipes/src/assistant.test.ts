import { beforeEach, describe, expect, it } from "bun:test";

import type {
	AssistantMessagePart,
	AssistantToolCall,
	AssistantTurnStatus,
} from "@ryot-io/contract/modules/assistant/schemas";
import {
	AssistantConversationId,
	AssistantMessageId,
	AssistantToolCallId,
	AssistantTurnId,
	PluginCaptureId,
	PluginId,
	PluginPackageId,
	PluginRevisionId,
} from "@ryot-io/contract/schema/brands";
import { CapabilityId, kernelCapabilityId } from "@ryot-io/contract/schema/capability";
import type { JsonValue } from "@ryot-io/contract/schema/json";

import { type AssistantConversationDetail, projectAssistantTranscript } from "./assistant";

type CallState = MessageRecord["calls"]["items"][number];
type ApprovalRecord = MessageRecord["approvals"]["items"][number];
type MessageRecord = AssistantConversationDetail["messages"]["items"][number];

const loaded = <Item>(items: readonly Item[]) => ({
	items,
	pageInfo: { limit: 100, hasMore: false },
});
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
const local = (id: string, name: "todo" | "question", input: JsonValue): AssistantToolCall => ({
	tool: name,
	kind: "tool",
	arguments: input,
	requiresApproval: false,
	modelCallId: `model-${id}`,
	id: AssistantToolCallId.make(id),
});
const state = (call: AssistantToolCall, outcome: Partial<CallState> = {}): CallState => ({
	id: call.id,
	error: null,
	revision: 1,
	status: null,
	answers: null,
	settled: true,
	decision: null,
	declined: null,
	interrupted: null,
	...outcome,
});
const capture = (captureId: string) => ({
	draftRevision: 2,
	layout: "full" as const,
	kind: "preview-capture" as const,
	pluginId: PluginId.make("plugin"),
	captureId: PluginCaptureId.make(captureId),
});

let sequence = 0;
const openings = new Map<string, number>();
const message = (
	id: string,
	role: "user" | "assistant",
	parts: readonly AssistantMessagePart[],
	input: {
		readonly turn?: string;
		readonly calls?: readonly CallState[];
		readonly status?: AssistantTurnStatus;
		readonly approvals?: readonly ApprovalRecord[];
		readonly previews?: MessageRecord["previews"]["items"];
	} = {},
): MessageRecord => {
	sequence += 1;
	const turnId = input.turn ?? "turn";
	if (!openings.has(turnId)) {
		openings.set(turnId, sequence);
	}
	return {
		role,
		parts,
		sequence,
		id: AssistantMessageId.make(id),
		calls: loaded(input.calls ?? []),
		turnId: AssistantTurnId.make(turnId),
		previews: loaded(input.previews ?? []),
		approvals: loaded(input.approvals ?? []),
		turn: loaded([
			{
				failure: null,
				completedAt: null,
				status: input.status ?? "running",
				createdAt: "2026-11-13T10:00:00.000Z",
				opening: openings.get(turnId) ?? sequence,
			},
		]),
	};
};
const page = (
	messages: readonly MessageRecord[],
	hasMore = false,
	queued: NonNullable<AssistantConversationDetail["conversation"]>["queued"]["items"] = [],
): AssistantConversationDetail => ({
	messages: {
		items: messages.toReversed(),
		pageInfo: { hasMore, limit: 40, nextCursor: hasMore ? "cursor" : null },
	},
	conversation: {
		revision: 1,
		title: "Pages",
		status: "working",
		queued: loaded(queued),
		createdAt: "2026-11-13T10:00:00.000Z",
		updatedAt: "2026-11-13T10:00:00.000Z",
		id: AssistantConversationId.make("conversation"),
	},
});
const arrange = (id: string, outcome: Partial<ApprovalRecord>): ApprovalRecord => ({
	error: null,
	revision: 2,
	change: null,
	settled: true,
	decision: "approve",
	id: AssistantToolCallId.make(id),
	call: {
		arguments: {},
		hostCallIndex: 0,
		kind: "capability",
		requiresApproval: true,
		id: AssistantToolCallId.make(id),
		parentId: AssistantToolCallId.make(`${id}-execute`),
		capability: {
			title: "Arrange Home",
			input: { type: "object" },
			source: { kind: "kernel" },
			output: { type: "object" },
			description: "Arranges Home.",
			id: kernelCapabilityId("application.apply"),
			hints: { readOnly: false, idempotent: false, destructive: false },
		},
	},
	...outcome,
});
const only = (pages: readonly AssistantConversationDetail[]) => {
	const [turn, ...rest] = projectAssistantTranscript(pages);
	expect(rest).toEqual([]);
	if (turn === undefined) {
		throw new Error("Expected one turn");
	}
	return turn;
};

describe("projectAssistantTranscript", () => {
	beforeEach(() => openings.clear());

	it("groups consecutive steps, orders replies, and places writes after the step that requested them", () => {
		const search = tool("search", "search");
		const execute = tool("execute", "execute");
		const write: ApprovalRecord = {
			error: null,
			revision: 1,
			change: null,
			settled: false,
			decision: null,
			id: AssistantToolCallId.make("execute:write:0"),
			call: {
				hostCallIndex: 0,
				kind: "capability",
				parentId: execute.id,
				requiresApproval: true,
				arguments: { savedViewId: "view" },
				id: AssistantToolCallId.make("execute:write:0"),
				capability: {
					input: { type: "object" },
					title: "Delete saved view",
					output: { type: "object" },
					source: { kind: "kernel" },
					description: "Delete a custom saved view",
					id: CapabilityId.make("kernel:saved-views.delete"),
					hints: { readOnly: false, idempotent: false, destructive: true },
				},
			},
		};
		const status = "awaiting-approval";
		const turn = only([
			page([
				message("prompt", "user", [{ kind: "text", text: "Delete my old page" }], { status }),
				message(
					"round-1",
					"assistant",
					[
						{ kind: "text", text: "Looking for the page." },
						{ replay: null, kind: "reasoning", text: "Find pages first" },
						{ call: search, kind: "tool-call" },
					],
					{ status, calls: [state(search)] },
				),
				message("round-2-text", "assistant", [{ text: "  ", kind: "text" }], { status }),
				message("round-2", "assistant", [{ call: execute, kind: "tool-call" }], {
					status,
					approvals: [write],
					calls: [state(execute, { settled: false })],
				}),
			]),
		]);
		expect(turn).toMatchObject({ status, partial: false, prompt: "Delete my old page" });
		expect(turn.entries.map((entry) => entry.kind)).toEqual(["reply", "steps", "approval"]);
		const [, steps, approval] = turn.entries;
		expect(steps).toMatchObject({
			kind: "steps",
			steps: [
				{ kind: "reasoning", text: "Find pages first" },
				{ kind: "tool", tool: "search", status: "done" },
				{ kind: "tool", tool: "execute", status: "running" },
			],
		});
		expect(approval).toMatchObject({ state: "pending", call: { id: write.id, turnId: "turn" } });
	});

	it("derives step and approval outcomes from projected results, decisions and the turn status", () => {
		const failed = tool("failed", "search");
		const declined = tool("declined", "plugin_activate", true);
		const unfinished = tool("unfinished", "search");
		const checked = tool("checked", "plugin_activate");
		const activate = tool("activate", "plugin_activate", true);
		const turn = only([
			page([
				message(
					"round",
					"assistant",
					[failed, declined, unfinished, checked, activate].map((call) => ({
						call,
						kind: "tool-call" as const,
					})),
					{
						status: "interrupted",
						calls: [
							state(failed, { error: "tool-failed" }),
							state(declined, { declined: true, decision: "decline" }),
							state(unfinished, { interrupted: true }),
							state(checked, { status: "untried" }),
							state(activate, { settled: false }),
						],
						previews: [
							{
								id: AssistantMessageId.make("preview"),
								part: {
									draftRevision: 3,
									kind: "plugin-preview",
									pluginId: PluginId.make("plugin"),
									revisionId: PluginRevisionId.make("revision"),
								},
							},
						],
					},
				),
			]),
		]);
		expect(turn.entries).toMatchObject([
			{ kind: "steps", steps: [{ status: "failed", resultStatus: null }] },
			{ kind: "approval", state: "declined", call: { call: declined } },
			{
				kind: "steps",
				steps: [
					{ resultStatus: null, status: "interrupted" },
					{ status: "done", resultStatus: "untried" },
				],
			},
			{ kind: "approval", state: "expired" },
			{
				id: "preview",
				kind: "plugin-preview",
				identity: { draftRevision: 3, pluginId: "plugin", revisionId: "revision" },
			},
		]);
	});

	it("reports a plugin installed in the turn whose Home arrangement was declined or failed, once the turn ends", () => {
		const review = {
			impact: [],
			changes: [],
			catalogs: {},
			baseCatalogs: {},
			metadata: {
				icon: "puzzle",
				version: "1.0.0",
				name: { key: "plugin.name" },
				description: { key: "plugin.description" },
				packageId: PluginPackageId.make("pushed/journal"),
			},
		};
		const activate: AssistantToolCall = {
			review,
			kind: "tool",
			arguments: {},
			requiresApproval: true,
			tool: "plugin_activate",
			modelCallId: "model-activate",
			id: AssistantToolCallId.make("activate"),
		};
		const project = (
			status: AssistantTurnStatus,
			installed: Partial<CallState>,
			...arrangements: readonly ApprovalRecord[]
		) =>
			only([
				page([
					message("activate", "assistant", [{ call: activate, kind: "tool-call" }], {
						status,
						calls: [state(activate, { decision: "approve", ...installed })],
					}),
					...arrangements.map((approval) => {
						const execute = tool(`${approval.id}-execute`, "execute");
						return message(approval.id, "assistant", [{ call: execute, kind: "tool-call" }], {
							status,
							approvals: [approval],
							calls: [state(execute)],
						});
					}),
				]),
			]).installedWithoutHome;
		const declined = arrange("declined", { decision: "decline" });
		const failed = arrange("failed", { error: "Couldn't change Home." });
		const placed = arrange("placed", {});
		expect(project("completed", {}, declined)).toEqual({ review, reason: "declined" });
		expect(project("failed", {}, failed)).toEqual({ review, reason: "failed" });
		expect(project("completed", {}, placed)).toBeNull();
		expect(project("completed", {}, declined, placed)).toBeNull();
		expect(project("completed", {}, placed, failed)).toEqual({ review, reason: "failed" });
		expect(project("awaiting-approval", {}, declined)).toBeNull();
		expect(project("completed", { error: "tool-failed" }, declined)).toBeNull();
		expect(project("completed", {})).toBeNull();
	});

	it("joins a turn split across pages and marks it partial until its opening message loads", () => {
		const turn = "split";
		const first = message("first-prompt", "user", [{ kind: "text", text: "First" }], {
			status: "completed",
			turn: `${turn}-first`,
		});
		const prompt = message("prompt", "user", [{ kind: "text", text: "Second" }], { turn });
		const reply = message("reply", "assistant", [{ kind: "text", text: "Working." }], { turn });
		const steer = message("steer", "user", [{ kind: "text", text: "Faster" }], { turn });
		const complete = message("next", "user", [{ kind: "text", text: "Third" }], {
			turn: `${turn}-third`,
		});
		const older = page([first, prompt]);
		expect(projectAssistantTranscript([page([reply, steer, complete], true)])).toMatchObject([
			{
				prompt: "",
				partial: true,
				entries: [
					{ kind: "reply", text: "Working." },
					{ kind: "steer", text: "Faster" },
				],
			},
			{ entries: [], partial: false, prompt: "Third" },
		]);
		const turns = projectAssistantTranscript([page([reply, steer, complete], true), older]);
		expect(turns.map(({ id, partial, prompt: text }) => ({ id, text, partial }))).toEqual([
			{ text: "First", partial: false, id: AssistantTurnId.make(`${turn}-first`) },
			{ partial: false, text: "Second", id: AssistantTurnId.make(turn) },
			{ text: "Third", partial: false, id: AssistantTurnId.make(`${turn}-third`) },
		]);
		expect(turns[1]?.entries.map((entry) => entry.kind)).toEqual(["reply", "steer"]);
	});

	it("projects a round's reasoning, text and tool calls in stream order and skips unrecorded slots", () => {
		const search = tool("search", "search");
		const turn = only([
			page([
				message("prompt", "user", [{ kind: "text", text: "Find it" }]),
				message(
					"round",
					"assistant",
					[
						{ replay: null, kind: "reasoning", text: "Look first" },
						{ kind: "text", text: "check X" },
						{ call: search, kind: "tool-call" },
						{ replay: null, kind: "reasoning", text: "Then answer" },
						{ kind: "text", text: "and Y" },
						{ kind: "tool-call-slot", toolCallId: AssistantToolCallId.make("unrecorded") },
					],
					{ calls: [state(search)] },
				),
			]),
		]);
		expect(turn.entries).toMatchObject([
			{ kind: "steps", steps: [{ kind: "reasoning", text: "Look first" }] },
			{ kind: "reply", text: "check X" },
			{
				kind: "steps",
				steps: [
					{ kind: "tool", tool: "search" },
					{ kind: "reasoning", text: "Then answer" },
				],
			},
			{ kind: "reply", text: "and Y" },
		]);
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
		const project = (status: AssistantTurnStatus, answer: Partial<CallState>) =>
			only([
				page([
					message("calls", "assistant", parts, {
						status,
						calls: [state(firstPlan), state(latestPlan), state(asked, answer)],
					}),
				]),
			]).entries.map((entry) => {
				if (entry.kind !== "question") {
					return entry;
				}
				const { call: _call, ...shown } = entry;
				return shown;
			});
		expect(project("awaiting-input", { settled: false })).toEqual([
			{ items, id: "plan-2", kind: "todo" },
			{ questions, id: "ask", answers: null, kind: "question", state: "pending" },
		]);
		expect(
			project("completed", { answers: [{ answer: "Grid", question: "Which layout?" }] })[1],
		).toEqual({ questions, id: "ask", kind: "question", answers: ["Grid"], state: "answered" });
		expect(project("interrupted", { interrupted: true })[1]).toMatchObject({
			answers: null,
			state: "expired",
		});
	});

	it("shows messages delivered mid-turn after the prompt and lists queued ones under their turn", () => {
		const queued = [
			{ id: "queued", capture: null, text: "Also add sleep", turnId: AssistantTurnId.make("turn") },
		];
		const turn = only([
			page(
				[
					message("prompt", "user", [{ kind: "text", text: "Build a page" }]),
					message("reply", "assistant", [{ kind: "text", text: "Starting." }]),
					message("steer", "user", [{ kind: "text", text: "Use a dark theme" }]),
					message("next", "user", [{ text: "Continue.", kind: "instruction" }]),
				],
				false,
				queued,
			),
		]);
		expect(turn.prompt).toBe("Build a page");
		expect(turn.entries).toEqual([
			{ id: "reply:0", kind: "reply", text: "Starting." },
			{ id: "steer:0", kind: "steer", text: "Use a dark theme" },
		]);
		expect(turn.queued).toEqual(queued);
	});

	it("shows captures sent with the prompt or alone, and a later message as a steer", () => {
		const turn = only([
			page([
				message("prompt", "user", [capture("first")]),
				message("steer", "user", [{ kind: "text", text: "And this" }, capture("second")]),
			]),
		]);
		expect(turn.entries).toEqual([
			{ id: "prompt:0", kind: "capture", capture: capture("first") },
			{ id: "steer:0", kind: "steer", text: "And this" },
			{ id: "steer:1", kind: "capture", capture: capture("second") },
		]);
	});

	it("keeps the first steer of a turn whose restored prompt lost its capture", () => {
		const turn = only([
			page([
				message("prompt", "user", []),
				message("steer", "user", [{ kind: "text", text: "And this" }]),
			]),
		]);
		expect(turn.entries).toEqual([{ id: "steer:0", kind: "steer", text: "And this" }]);
	});
});
