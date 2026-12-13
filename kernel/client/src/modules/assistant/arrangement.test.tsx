import { expect } from "bun:test";

import type {
	AssistantToolCall,
	DecideAssistantToolCallBody,
} from "@ryot-io/contract/modules/assistant/schemas";
import { AssistantError } from "@ryot-io/contract/modules/assistant/schemas";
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

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeAssistantApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";

import { AssistantApproval } from "./approval";

const turnId = AssistantTurnId.make("turn");
const conversationId = AssistantConversationId.make("conversation");
const empty = () => Effect.succeed({ data: {} });

const arrangementCall = (slug: string, title: string, args: JsonValue): AssistantCallRecord => {
	const call: AssistantToolCall = {
		arguments: args,
		hostCallIndex: 0,
		kind: "capability",
		requiresApproval: true,
		parentId: AssistantToolCallId.make("execute"),
		id: AssistantToolCallId.make(`execute:${slug}:0`),
		capability: {
			title,
			input: { type: "object" },
			source: { kind: "kernel" },
			output: { type: "object" },
			id: kernelCapabilityId(slug),
			description: "Changes the arranged destinations.",
			hints: { readOnly: false, idempotent: false, destructive: false },
		},
	};
	return { call, turnId, revision: 2, id: call.id, settled: false, decision: null };
};

const mountApproval = (
	record: AssistantCallRecord,
	decisions: DecideAssistantToolCallBody[] = [],
) =>
	mountHostedTestScreen(
		<AssistantApproval
			catalog={[]}
			call={record}
			state="pending"
			disabled={false}
			conversationId={conversationId}
		/>,
		{
			query: empty,
			layer: makeAssistantApi({
				decide: (_scope, request) =>
					Effect.sync(() => {
						decisions.push(request.payload);
						return { turnId, conversationId };
					}),
			}),
		},
	);

it.live(
	"confirms an arrangement by what it adds, removes, and leaves in order",
	() =>
		Effect.gen(function* () {
			const decisions: DecideAssistantToolCallBody[] = [];
			const record = arrangementCall("application.apply", "Arrange destinations", {
				proposal: {
					revision: 7,
					added: ["Notes"],
					removed: ["Tasks"],
					keys: ["notes-destination"],
					after: ["Journal", "Notes"],
					before: ["Journal", "Tasks"],
				},
			});
			const view = mountApproval(record, decisions);
			try {
				const card = yield* Effect.promise(() =>
					screen.findByRole("region", { name: "Approve Arrange destinations" }),
				);
				const adds = within(card).getByText("Adds").nextElementSibling;
				const removes = within(card).getByText("Removes").nextElementSibling;
				expect(adds?.textContent).toBe("Notes");
				expect(removes?.textContent).toBe("Tasks");
				expect(within(card).queryByText("Rearranged")).toBeNull();
				const after = within(card).getByRole("region", { name: "After this change" });
				expect(
					within(after)
						.getAllByRole("listitem")
						.map((item) => item.textContent),
				).toEqual(["1Journal", "2Notes Added"]);
				expect(within(card).getByText("Your history and imports stay as they are.")).toBeDefined();
				expect(within(card).queryByText(/Changes the arranged destinations/)).toBeNull();
				expect(within(card).queryByText(/notes-destination|revision/)).toBeNull();
				expect(within(card).queryByRole("button", { name: "Show raw input" })).toBeNull();
				fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(decisions).toEqual([
							{
								turnId,
								conversationId,
								decision: "approve",
								expectedRevision: 2,
								toolCallId: record.id,
							},
						]),
					),
				);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"describes an undo that only restores the earlier order",
	() =>
		Effect.gen(function* () {
			const view = mountApproval(
				arrangementCall("application.undo", "Undo arrangement", {
					proposal: {
						added: [],
						removed: [],
						after: ["Journal", "Notes", "Log entry"],
						before: ["Notes", "Journal", "Log entry"],
					},
				}),
			);
			try {
				const card = yield* Effect.promise(() =>
					screen.findByRole("region", { name: "Approve Undo arrangement" }),
				);
				expect(within(card).getByText("Puts back your earlier arrangement.")).toBeDefined();
				expect(within(card).getByText("Rearranged")).toBeDefined();
				expect(within(card).queryByText("Adds")).toBeNull();
				expect(within(card).queryByText("Removes")).toBeNull();
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"says nothing is left when an arrangement removes every destination",
	() =>
		Effect.gen(function* () {
			const view = mountApproval(
				arrangementCall("application.apply", "Arrange destinations", {
					proposal: { added: [], after: [], before: ["Journal"], removed: ["Journal"] },
				}),
			);
			try {
				const card = yield* Effect.promise(() =>
					screen.findByRole("region", { name: "Approve Arrange destinations" }),
				);
				expect(within(card).getByText("Nothing left")).toBeDefined();
				expect(within(card).queryByText("Rearranged")).toBeNull();
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"offers only declining when an arrangement proposal can't be read",
	() =>
		Effect.gen(function* () {
			const decisions: DecideAssistantToolCallBody[] = [];
			const record = arrangementCall("application.apply", "Arrange destinations", {
				proposal: { after: "Journal", before: ["Journal"] },
			});
			const view = mountApproval(record, decisions);
			try {
				const card = yield* Effect.promise(() =>
					screen.findByRole("region", { name: "Approve Arrange destinations" }),
				);
				expect(within(card).getByRole("status").textContent).toBe(
					"Couldn't read this change. Decline it and ask Ryo again.",
				);
				expect(within(card).queryByText("After this change")).toBeNull();
				expect(within(card).queryByRole("button", { name: "Approve" })).toBeNull();
				expect(within(card).queryByRole("button", { name: "Revise" })).toBeNull();
				expect(within(card).queryByRole("button", { name: "Show raw input" })).toBeNull();
				fireEvent.click(within(card).getByRole("button", { name: "Decline" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(decisions.map(({ decision }) => decision)).toEqual(["decline"])),
				);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"sends written feedback as a declined revision and keeps it after a conflict",
	() =>
		Effect.gen(function* () {
			const decisions: DecideAssistantToolCallBody[] = [];
			const record = arrangementCall("application.apply", "Arrange destinations", {
				proposal: { before: [], removed: [], added: ["Notes"], after: ["Notes"] },
			});
			const view = mountHostedTestScreen(
				<AssistantApproval
					catalog={[]}
					call={record}
					state="pending"
					disabled={false}
					conversationId={conversationId}
				/>,
				{
					query: empty,
					layer: makeAssistantApi({
						decide: (_scope, request) =>
							Effect.suspend(() => {
								decisions.push(request.payload);
								return Effect.fail(
									new AuthenticatedApiError({
										cause: new AssistantError({ reason: { code: "decision-conflict" } }),
									}),
								);
							}),
					}),
				},
			);
			try {
				const card = yield* Effect.promise(() =>
					screen.findByRole("region", { name: "Approve Arrange destinations" }),
				);
				fireEvent.click(within(card).getByRole("button", { name: "Revise" }));
				const feedback = within(card).getByRole("textbox", { name: "What should Ryo change?" });
				expect(document.activeElement).toBe(feedback);
				expect(feedback.getAttribute("maxlength")).toBe("2000");
				expect(within(card).queryByRole("button", { name: "Approve" })).toBeNull();
				expect(within(card).queryByRole("button", { name: "Decline" })).toBeNull();
				fireEvent.change(feedback, { target: { value: "   " } });
				expect(within(card).getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(
					true,
				);
				fireEvent.click(within(card).getByRole("button", { name: "Cancel" }));
				expect(within(card).queryByRole("textbox")).toBeNull();
				expect(document.activeElement).toBe(within(card).getByRole("button", { name: "Revise" }));
				fireEvent.click(within(card).getByRole("button", { name: "Revise" }));
				const reopened = within(card).getByRole("textbox", { name: "What should Ryo change?" });
				expect(reopened).toHaveProperty("value", "");
				fireEvent.change(reopened, { target: { value: "  Keep Notes last  " } });
				fireEvent.click(within(card).getByRole("button", { name: "Send" }));
				yield* Effect.promise(() => within(card).findByText(/Refresh the conversation/));
				expect(decisions).toEqual([
					{
						turnId,
						conversationId,
						decision: "decline",
						expectedRevision: 2,
						toolCallId: record.id,
						revisionRequest: "Keep Notes last",
					},
				]);
				expect(reopened).toHaveProperty("value", "  Keep Notes last  ");
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"offers revising a Home customization",
	() =>
		Effect.gen(function* () {
			const view = mountApproval(
				arrangementCall("application.customize.apply", "Customize Home", {
					pages: [],
					title: "",
					unit: null,
					actions: [],
					summaries: [],
					expectedRevision: 1,
					fingerprint: "review",
					change: { kind: "undo" },
					submittedAt: "2026-12-12T00:00:00.000Z",
				}),
			);
			try {
				const card = yield* Effect.promise(() =>
					screen.findByRole("region", { name: "Approve Customize Home" }),
				);
				expect(within(card).getByRole("button", { name: "Revise" })).toBeDefined();
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);
