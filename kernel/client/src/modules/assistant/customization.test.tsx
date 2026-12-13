import { expect } from "bun:test";

import type {
	AssistantToolCall,
	DecideAssistantToolCallBody,
} from "@ryot-io/contract/modules/assistant/schemas";
import {
	AssistantConversationId,
	AssistantToolCallId,
	AssistantTurnId,
} from "@ryot-io/contract/schema/brands";
import { kernelCapabilityId } from "@ryot-io/contract/schema/capability";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { AssistantCallRecord } from "@ryot-io/ryotql-recipes/assistant";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { makeAssistantApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";

import { AssistantApproval } from "./approval";

const turnId = AssistantTurnId.make("turn");
const conversationId = AssistantConversationId.make("conversation");

const proposal = (change: JsonValue, names: Readonly<Record<string, JsonValue>> = {}) => ({
	change,
	title: "",
	pages: [],
	unit: null,
	actions: [],
	summaries: [],
	expectedRevision: 4,
	fingerprint: "fingerprint-secret",
	submittedAt: "2026-12-01T10:00:00.000Z",
	...names,
});

const fields = [
	{ options: [], id: "weight", maximum: null, name: "Weight", kind: "number", retired: false },
	{ id: "note", options: [], name: "Note", kind: "text", maximum: null, retired: false },
];

const customizationCall = (args: JsonValue): AssistantCallRecord => {
	const call: AssistantToolCall = {
		arguments: args,
		hostCallIndex: 0,
		kind: "capability",
		requiresApproval: true,
		parentId: AssistantToolCallId.make("execute"),
		id: AssistantToolCallId.make("execute:application.customize.apply:0"),
		capability: {
			title: "Customize Home",
			input: { type: "object" },
			source: { kind: "kernel" },
			output: { type: "object" },
			id: kernelCapabilityId("application.customize.apply"),
			description: "Applies a previewed Home customization.",
			hints: { readOnly: false, idempotent: false, destructive: false },
		},
	};
	return { call, turnId, revision: 2, id: call.id, settled: false, decision: null };
};

const mountApproval = (args: JsonValue) => {
	const decisions: DecideAssistantToolCallBody[] = [];
	const queries: unknown[] = [];
	const view = mountHostedTestScreen(
		<AssistantApproval
			catalog={[]}
			state="pending"
			disabled={false}
			call={customizationCall(args)}
			conversationId={conversationId}
		/>,
		{
			query: (request) => {
				queries.push(request);
				return Effect.succeed({ data: {} });
			},
			layer: makeAssistantApi({
				decide: (_scope, request) =>
					Effect.sync(() => {
						decisions.push(request.payload);
						return { turnId, conversationId };
					}),
			}),
		},
	);
	return Effect.acquireRelease(Effect.succeed(view), () => Effect.promise(view.dispose)).pipe(
		Effect.andThen(() =>
			Effect.promise(() => screen.findByRole("region", { name: "Approve Customize Home" })),
		),
		Effect.map((card) => ({ card, queries, decisions })),
	);
};

const approve = (card: HTMLElement, decisions: readonly DecideAssistantToolCallBody[]) => {
	fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
	return Effect.promise(() =>
		waitFor(() =>
			expect(decisions).toEqual([
				{
					turnId,
					conversationId,
					decision: "approve",
					expectedRevision: 2,
					toolCallId: AssistantToolCallId.make("execute:application.customize.apply:0"),
				},
			]),
		),
	);
};

const detail = (card: HTMLElement, label: string) =>
	within(card).getByText(label, { selector: "dt" }).nextElementSibling?.textContent;

it.live(
	"describes a Home layout by its sections and named lists without identifiers",
	() =>
		Effect.gen(function* () {
			const { card, decisions } = yield* mountApproval(
				proposal(
					{
						kind: "layout",
						layout: {
							actions: null,
							summaries: [],
							mode: "focused",
							pages: ["page-reading", "page-runs"],
							sections: ["pages", "actions", "shortcuts"],
						},
					},
					{ pages: ["Reading", "Runs"], actions: ["Ignored suggestion"] },
				),
			);
			expect(within(card).getByText("Changes how Home is laid out")).toBeDefined();
			expect(within(card).getByText("Home", { selector: "p" })).toBeDefined();
			expect(detail(card, "Layout")).toBe("Focused");
			expect(detail(card, "Sections")).toBe("PagesPinnedShortcuts");
			expect(detail(card, "Pinned")).toBe("Suggested");
			expect(detail(card, "Latest")).toBe("None");
			expect(detail(card, "Pages")).toBe("ReadingRuns");
			expect(within(card).getByText("Changes only your Home.")).toBeDefined();
			expect(
				within(card).getByText(
					"Doesn't install anything, change your entries, or give Ryo more access.",
				),
			).toBeDefined();
			expect(within(card).queryByRole("region", { name: "Try it" })).toBeNull();
			expect(within(card).queryByText(/page-|fingerprint|Ignored/)).toBeNull();
			expect(within(card).queryByRole("button", { name: "Show raw input" })).toBeNull();
			yield* approve(card, decisions);
		}).pipe(Effect.scoped),
	testTimeout,
);

it.live(
	"lets a numeric shortcut take a sample value that is never sent",
	() =>
		Effect.gen(function* () {
			const { card, queries, decisions } = yield* mountApproval(
				proposal(
					{
						remove: false,
						kind: "shortcut",
						optionId: "weight-option",
						action: {
							packageId: "ryot/fitness",
							operationSlug: "log-weight",
							installationId: "installation",
						},
					},
					{ unit: "kg", title: "Body weight" },
				),
			);
			expect(within(card).getByText("Adds a shortcut to Home")).toBeDefined();
			expect(within(card).getByText("Body weight", { selector: "p" })).toBeDefined();
			expect(detail(card, "Unit")).toBe("kg");
			const sample = within(card).getByRole("region", { name: "Try it" });
			const input = within(sample).getByRole("textbox", { name: "Body weight" });
			fireEvent.change(input, { target: { value: "72.5" } });
			expect(input).toHaveProperty("value", "72.5");
			expect(within(sample).getByText("kg")).toBeDefined();
			expect(within(card).queryByText(/weight-option|log-weight|ryot\/fitness/)).toBeNull();
			yield* approve(card, decisions);
			expect(queries).toEqual([]);
		}).pipe(Effect.scoped),
	testTimeout,
);

it.live(
	"previews a form through its preset and keeps sample answers local",
	() =>
		Effect.gen(function* () {
			const { card, queries, decisions } = yield* mountApproval(
				proposal(
					{
						fields,
						kind: "form",
						remove: false,
						scope: "scope",
						key: "tracker-key",
						preset: {
							id: "morning",
							name: "Morning",
							rules: [
								{ when: null, initial: 70, hidden: false, required: true, fieldId: "weight" },
								{ when: null, hidden: true, initial: null, required: false, fieldId: "note" },
							],
						},
					},
					{ title: "Body" },
				),
			);
			expect(within(card).getByText("Sets up a form for a tracker")).toBeDefined();
			expect(detail(card, "Form")).toBe("Morning");
			expect(within(card).getByText("Changes only this tracker.")).toBeDefined();
			const sample = within(card).getByRole("region", { name: "Try it" });
			const weight = within(sample).getByRole("textbox", { name: "Weight" });
			expect(weight).toHaveProperty("value", "70");
			expect(within(sample).queryByRole("textbox", { name: "Note" })).toBeNull();
			fireEvent.click(within(sample).getByRole("radio", { name: "All questions" }));
			fireEvent.change(within(sample).getByRole("textbox", { name: "Note" }), {
				target: { value: "Private sample" },
			});
			expect(within(card).queryByText(/tracker-key|scope|morning/)).toBeNull();
			yield* approve(card, decisions);
			expect(queries).toEqual([]);
		}).pipe(Effect.scoped),
	testTimeout,
);

it.live(
	"previews added fields with every question",
	() =>
		Effect.gen(function* () {
			const { card } = yield* mountApproval(
				proposal({ fields, kind: "fields", scope: "scope", key: "tracker-key" }, { title: "Body" }),
			);
			expect(within(card).getByText("Adds fields to a tracker")).toBeDefined();
			const sample = within(card).getByRole("region", { name: "Try it" });
			expect(within(sample).getByRole("textbox", { name: "Weight" })).toBeDefined();
			expect(within(sample).getByRole("textbox", { name: "Note" })).toBeDefined();
			expect(within(sample).queryByRole("radio")).toBeNull();
		}).pipe(Effect.scoped),
	testTimeout,
);

it.live(
	"names the tracker an undo returns to",
	() =>
		Effect.gen(function* () {
			const { card } = yield* mountApproval(proposal({ kind: "undo" }, { title: "Reading log" }));
			expect(within(card).getByText("Undoes your latest change")).toBeDefined();
			expect(within(card).getByText("Reading log", { selector: "p" })).toBeDefined();
			expect(within(card).getByText("Changes only this tracker.")).toBeDefined();
			expect(within(card).queryByRole("region", { name: "Try it" })).toBeNull();
		}).pipe(Effect.scoped),
	testTimeout,
);

it.live(
	"offers only declining when a customization can't be read",
	() =>
		Effect.gen(function* () {
			const { card, decisions } = yield* mountApproval({ proposal: proposal({ kind: "undo" }) });
			expect(within(card).getByRole("status").textContent).toBe(
				"Couldn't read this change. Decline it and ask Ryo again.",
			);
			expect(within(card).queryByText("Undoes your latest change")).toBeNull();
			expect(within(card).queryByRole("button", { name: "Approve" })).toBeNull();
			expect(within(card).queryByRole("button", { name: "Show raw input" })).toBeNull();
			fireEvent.click(within(card).getByRole("button", { name: "Decline" }));
			yield* Effect.promise(() =>
				waitFor(() => expect(decisions.map(({ decision }) => decision)).toEqual(["decline"])),
			);
		}).pipe(Effect.scoped),
	testTimeout,
);
