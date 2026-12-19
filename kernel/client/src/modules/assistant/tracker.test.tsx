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

const proposal = (
	expectedRevision: number,
	retired: boolean,
	placement: "add" | "remove" | "unchanged",
	sharedWith: readonly string[] = [],
) => ({
	placement,
	sharedWith,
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
	return { call, turnId, revision: 2, id: call.id, change: null, settled: false, decision: null };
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
			const record = trackerCall(proposal(0, false, "add", ["Library"]));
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
				expect(within(card).getByText("Adds it to Home, navigation and search.")).toBeDefined();
				expect(within(card).getByText("Shares its items with Library.")).toBeDefined();
				expect(
					within(card).getByText(
						"Approving lets Ryo see the resulting fields and choices until someone else changes them or you revoke access. Ryo still can't read or change your entries.",
					),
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
	"tries an entry against the proposed fields without deciding or saving it",
	() =>
		Effect.gen(function* () {
			const decisions: DecideAssistantToolCallBody[] = [];
			const view = mountApproval(trackerCall(proposal(3, false, "unchanged")), decisions);
			try {
				const card = yield* findCard();
				const trigger = within(card).getByRole("button", { name: "Try an entry" });
				expect(trigger.getAttribute("aria-expanded")).toBe("false");
				expect(within(card).queryByRole("textbox", { name: "Pages" })).toBeNull();
				fireEvent.click(trigger);
				const pages = yield* Effect.promise(() =>
					within(card).findByRole("textbox", { name: "Pages" }),
				);
				expect(
					within(card).getByText(
						"Answers here stay on this screen. Nothing is saved or added to your history.",
					),
				).toBeDefined();
				fireEvent.change(pages, { target: { value: "42" } });
				expect(pages).toHaveProperty("value", "42");
				const mood = within(card).getByRole("radiogroup", { name: "Mood" });
				fireEvent.click(within(mood).getByRole("radio", { name: "Calm" }));
				expect(within(mood).getByRole("radio", { name: "Calm" }).getAttribute("aria-checked")).toBe(
					"true",
				);
				expect(within(mood).queryByRole("radio", { name: "Bored" })).toBeNull();
				expect(within(card).getByRole("radiogroup", { name: "Score" })).toBeDefined();
				expect(within(card).queryByRole("textbox", { name: "Place" })).toBeNull();
				expect(decisions).toEqual([]);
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
			const view = mountApproval(trackerCall(proposal(3, false, "unchanged")));
			try {
				const card = yield* findCard();
				expect(within(card).getByText("Changes a tracker")).toBeDefined();
				expect(within(card).queryByText("Creates a tracker")).toBeNull();
				expect(within(card).getByRole("region", { name: "Fields" })).toBeDefined();
				expect(within(card).queryByText(/Home, navigation and search/)).toBeNull();
				expect(within(card).queryByText(/^Shares its items/)).toBeNull();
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
			const view = mountApproval(trackerCall(proposal(3, true, "remove")));
			try {
				const card = yield* findCard();
				expect(within(card).getByText("Retires a tracker")).toBeDefined();
				expect(within(card).getByText("Reading log")).toBeDefined();
				expect(within(card).queryByRole("region", { name: "Fields" })).toBeNull();
				expect(within(card).queryByRole("button", { name: "Try an entry" })).toBeNull();
				expect(
					within(card).getByText("Entries you've already recorded stay as they are."),
				).toBeDefined();
				expect(
					within(card).getByText("Removes it from Home, navigation and search."),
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
			const view = mountApproval(trackerCall({ proposal: proposal(0, false, "add") }), decisions);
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

it.live(
	"shows the map, the filter and a sample that keeps location, photos and links private",
	() =>
		Effect.gen(function* () {
			const record = trackerCall({
				...proposal(0, false, "add"),
				edit: {
					retired: false,
					expectedRevision: 0,
					design: {
						...design,
						map: true,
						hintFieldId: null,
						revisitFieldId: "again",
						fields: [
							{
								id: "where",
								options: [],
								maximum: null,
								name: "Where",
								retired: false,
								kind: "location",
							},
							{
								id: "shots",
								options: [],
								maximum: null,
								name: "Shots",
								retired: false,
								kind: "photos",
							},
							{
								id: "again",
								options: [],
								maximum: null,
								name: "Again",
								retired: false,
								kind: "boolean",
							},
							{
								options: [],
								id: "visits",
								maximum: null,
								kind: "links",
								name: "Visits",
								retired: false,
							},
						],
					},
				},
			});
			const view = mountApproval(record);
			try {
				const card = yield* findCard();
				const fields = within(card).getByRole("region", { name: "Fields" });
				expect(
					within(fields)
						.getAllByRole("listitem")
						.map((row) => row.textContent),
				).toEqual([
					"WhereLocationOptional. It's never looked up with another service.",
					"ShotsPhotosPhotos stay private unless you include them on a shared page.",
					"AgainYes or no",
					"VisitsLinks",
				]);
				expect(within(fields).getByText("Filter by “Again”")).toBeDefined();
				expect(
					within(fields).getByText(
						"Shows entries that have a location on a map. Entries without one stay in the list.",
					),
				).toBeDefined();
				fireEvent.click(within(card).getByRole("button", { name: "Try an entry" }));
				const photo = yield* Effect.promise(() =>
					within(card).findByRole("button", { name: "Add photo" }),
				);
				expect(photo.hasAttribute("disabled")).toBe(true);
				expect(
					within(card).getByRole("textbox", { name: "Latitude" }).hasAttribute("disabled"),
				).toBe(true);
				expect(within(card).getByText("Nothing linked")).toBeDefined();
				expect(within(card).queryByRole("searchbox")).toBeNull();
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);
