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

import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";

import { AssistantApproval } from "./approval";

const turnId = AssistantTurnId.make("turn");
const conversationId = AssistantConversationId.make("conversation");

const proposal = (change: JsonValue, names: Readonly<Record<string, JsonValue>> = {}) => ({
	change,
	title: "",
	unit: null,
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
	return { call, turnId, revision: 2, id: call.id, change: null, settled: false, decision: null };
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
			layer: makeAuthenticatedApiStub({
				assistant: {
					decide: (_scope, request) =>
						Effect.sync(() => {
							decisions.push(request.payload);
							return { turnId, conversationId };
						}),
				},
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
	"previews a form through its preset and keeps sample answers local",
	() =>
		Effect.gen(function* () {
			const { card, queries, decisions } = yield* mountApproval(
				proposal(
					{
						fields,
						kind: "form",
						remove: false,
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
			expect(within(card).queryByText(/tracker-key|morning/)).toBeNull();
			yield* approve(card, decisions);
			expect(queries).toEqual([]);
		}).pipe(Effect.scoped),
	testTimeout,
);
