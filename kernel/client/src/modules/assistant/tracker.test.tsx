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
const empty = () => Effect.succeed({ data: {} });

const design = {
	id: "reading",
	itemName: "Book",
	itemTypeId: "book",
	name: "Reading log",
	hintFieldId: "pages",
	entryName: "Reading session",
	fields: [
		{ id: "pages", options: [], name: "Pages", maximum: null, kind: "number", retired: false },
		{
			id: "mood",
			name: "Mood",
			maximum: null,
			kind: "choice",
			retired: false,
			options: [
				{ id: "calm", name: "Calm", retired: false },
				{ id: "bored", name: "Bored", retired: true },
			],
		},
		{ maximum: 5, id: "score", options: [], name: "Score", kind: "rating", retired: false },
		{ id: "place", options: [], kind: "text", name: "Place", maximum: null, retired: true },
	],
};

const proposal = (expectedRevision: number, retired: boolean) => ({
	fingerprint: "fingerprint",
	idempotencyKey: "tracker-key",
	expectedApplicationRevision: 4,
	submittedAt: "2026-12-01T10:00:00.000Z",
	edit: { design, retired, expectedRevision },
});

const trackerCall = (args: JsonValue): AssistantCallRecord => {
	const call: AssistantToolCall = {
		arguments: args,
		hostCallIndex: 0,
		kind: "capability",
		requiresApproval: true,
		parentId: AssistantToolCallId.make("execute"),
		id: AssistantToolCallId.make("execute:application.tracker.apply:0"),
		capability: {
			title: "Change tracker",
			input: { type: "object" },
			source: { kind: "kernel" },
			output: { type: "object" },
			description: "Applies a previewed tracker design.",
			id: kernelCapabilityId("application.tracker.apply"),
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

const findCard = () =>
	Effect.promise(() => screen.findByRole("region", { name: "Approve Change tracker" }));

it.live(
	"describes a new tracker by its item, entry, fields, choices, and hint",
	() =>
		Effect.gen(function* () {
			const decisions: DecideAssistantToolCallBody[] = [];
			const record = trackerCall(proposal(0, false));
			const view = mountApproval(record, decisions);
			try {
				const card = yield* findCard();
				expect(within(card).getByText("Creates a tracker")).toBeDefined();
				expect(within(card).getByText("Reading log")).toBeDefined();
				expect(within(card).getByText("Item").nextElementSibling?.textContent).toBe("Book");
				expect(within(card).getByText("Entry").nextElementSibling?.textContent).toBe(
					"Reading session",
				);
				const fields = within(card).getByRole("region", { name: "Fields" });
				const rows = within(fields)
					.getAllByRole("listitem")
					.filter((item) => item.parentElement?.parentElement === fields);
				expect(rows.map((row) => row.textContent)).toEqual([
					"PagesNumberShows your last answer when you add an entry.",
					"MoodOne choiceCalmBoredRetired",
					"ScoreRating out of 5",
					"PlaceTextRetired",
				]);
				expect(
					within(card).getByText("Entries you've already recorded stay as they are."),
				).toBeDefined();
				expect(
					within(card).getByText("This doesn't let Ryo read or change your entries."),
				).toBeDefined();
				expect(within(card).queryByText(/reading|book|fingerprint|tracker-key/)).toBeNull();
				expect(within(card).queryByRole("button", { name: "Show raw input" })).toBeNull();
				fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(decisions.map(({ decision }) => decision)).toEqual(["approve"])),
				);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"marks a change to an existing tracker as a revision",
	() =>
		Effect.gen(function* () {
			const view = mountApproval(trackerCall(proposal(3, false)));
			try {
				const card = yield* findCard();
				expect(within(card).getByText("Changes a tracker")).toBeDefined();
				expect(within(card).queryByText("Creates a tracker")).toBeNull();
				expect(within(card).getByRole("region", { name: "Fields" })).toBeDefined();
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"retires a tracker without listing its fields",
	() =>
		Effect.gen(function* () {
			const view = mountApproval(trackerCall(proposal(3, true)));
			try {
				const card = yield* findCard();
				expect(within(card).getByText("Retires a tracker")).toBeDefined();
				expect(within(card).getByText("Reading log")).toBeDefined();
				expect(within(card).queryByRole("region", { name: "Fields" })).toBeNull();
				expect(
					within(card).getByText("Entries you've already recorded stay as they are."),
				).toBeDefined();
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"offers only declining when a tracker proposal can't be read",
	() =>
		Effect.gen(function* () {
			const decisions: DecideAssistantToolCallBody[] = [];
			const view = mountApproval(trackerCall({ proposal: proposal(0, false) }), decisions);
			try {
				const card = yield* findCard();
				expect(within(card).getByRole("status").textContent).toBe(
					"Couldn't read this change. Decline it and ask Ryo again.",
				);
				expect(within(card).queryByText("Reading log")).toBeNull();
				expect(within(card).queryByRole("button", { name: "Approve" })).toBeNull();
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
