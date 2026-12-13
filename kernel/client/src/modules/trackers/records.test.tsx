import { expect } from "bun:test";

import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";

import { TrackerRecords } from "./records";
import type {
	TrackerPageData,
	TrackerPageInput,
	TrackerRecordEntry,
	TrackerWriteInput,
} from "./records-service";

const uuid = /^[0-9a-f-]{36}$/;
const backdated = new Date("2026-01-02T00:00").toISOString();
const edge = { compact: false, intent: "none", owner: "kernel" } as const;

const definition: TrackerDefinition = {
	revision: 7,
	retired: false,
	id: "tracker-1",
	name: "Tracker",
	hintFieldId: "note",
	itemName: "Subject",
	entryName: "Session",
	itemTypeId: "type-1",
	fields: [
		{ id: "note", options: [], name: "Note", kind: "text", maximum: null, retired: false },
		{ id: "again", options: [], name: "Again", maximum: null, retired: false, kind: "boolean" },
		{ id: "old", options: [], kind: "text", maximum: null, retired: true, name: "Earlier" },
	],
};

const alpha = { id: "alpha", revision: 2, name: "Alpha", itemTypeId: "type-1" };
const beta = { id: "beta", revision: 1, name: "Beta", itemTypeId: "type-1" };

const entries: readonly TrackerRecordEntry[] = [
	{
		id: "e1",
		revision: 3,
		itemId: "alpha",
		itemName: "Alpha",
		trackerId: "tracker-1",
		occurredAt: "2026-01-03T10:00:00.000Z",
		answers: { again: true, old: "Historic", note: "Second note" },
	},
	{
		id: "e0",
		revision: 1,
		itemId: "alpha",
		itemName: "Alpha",
		trackerId: "tracker-1",
		occurredAt: "2026-01-01T08:00:00.000Z",
		answers: { again: false, note: "First note" },
	},
];

const pageFor = (query: TrackerPageInput): TrackerPageData => {
	const scoped = entries.filter(
		(entry) => query.itemId === undefined || entry.itemId === query.itemId,
	);
	const before = query.before;
	const previous =
		query.itemId === undefined || before === undefined
			? undefined
			: scoped.find((entry) => entry.id !== query.entryId && entry.occurredAt < before);
	let items = query.offset === 1 ? [beta] : [alpha];
	if (query.search !== undefined) {
		items = [alpha, beta].filter((item) => item.name.toLowerCase().includes(query.search ?? ""));
	}
	return {
		items,
		definition,
		entries: scoped,
		nextEntries: null,
		nextItems: query.search === undefined && query.offset === undefined ? 1 : null,
		previous:
			previous === undefined
				? null
				: {
						id: previous.id,
						itemId: previous.itemId,
						answers: previous.answers,
						revision: previous.revision,
						trackerId: previous.trackerId,
						occurredAt: previous.occurredAt,
					},
	};
};

const mountRecords = () => {
	const reads: TrackerPageInput[] = [];
	const writes: TrackerWriteInput[] = [];
	const view = mountHostedTestScreen(
		<EdgeContext.Provider value={edge}>
			<TrackerRecords trackerId="tracker-1" />
		</EdgeContext.Provider>,
		{
			query: () => Effect.succeed({ data: {} }),
			layer: makeApplicationsApi({
				trackerPage: (_scope, request) =>
					Effect.sync(() => {
						reads.push(request.query);
						return pageFor(request.query);
					}),
				writeTracker: (_scope, request) =>
					Effect.sync(() => {
						writes.push(request.payload);
						return { revision: 1, id: request.payload.change.id };
					}),
			}),
		},
	);
	return { ...view, reads, writes };
};

const dialog = (name: string) => screen.getByRole("dialog", { name });

it.live(
	"pages and searches the item list",
	() =>
		Effect.gen(function* () {
			const view = mountRecords();
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			yield* Effect.promise(() => screen.findByRole("button", { name: "Alpha" }));
			fireEvent.click(screen.getByRole("button", { name: "Load more" }));
			yield* Effect.promise(() => screen.findByRole("button", { name: "Beta" }));
			expect(view.reads).toContainEqual({ offset: 1, trackerId: "tracker-1" });
			fireEvent.change(screen.getByRole("searchbox", { name: "Search" }), {
				target: { value: "be" },
			});
			yield* Effect.promise(() =>
				waitFor(() => expect(view.reads).toContainEqual({ search: "be", trackerId: "tracker-1" })),
			);
			yield* Effect.promise(() => screen.findByRole("button", { name: "Beta" }));
			expect(screen.queryByRole("button", { name: "Alpha" })).toBeNull();
		}),
	testTimeout,
);

it.live(
	"shows the latest earlier answer above the field and follows a backdated time",
	() =>
		Effect.gen(function* () {
			const view = mountRecords();
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			yield* Effect.promise(() => view.advance(Date.parse("2026-03-01T00:00:00.000Z")));
			fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Alpha" })));
			const history = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Alpha" }));
			yield* Effect.promise(() => within(history).findByText("Historic"));
			expect(view.reads).toContainEqual({ itemId: "alpha", trackerId: "tracker-1" });
			fireEvent.click(within(history).getByRole("button", { name: "Log" }));
			const form = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
			yield* Effect.promise(() => within(form).findByText("Second note"));
			expect(within(form).getByRole("textbox", { name: "Note" })).toHaveProperty("value", "");
			fireEvent.change(within(form).getByLabelText("When"), {
				target: { value: "2026-01-02T00:00" },
			});
			yield* Effect.promise(() => within(form).findByText("First note"));
			expect(view.reads).toContainEqual({
				itemId: "alpha",
				before: backdated,
				trackerId: "tracker-1",
			});
			fireEvent.change(within(form).getByRole("textbox", { name: "Note" }), {
				target: { value: "Third note" },
			});
			fireEvent.click(within(form).getByRole("radio", { name: "Yes" }));
			fireEvent.click(within(form).getByRole("button", { name: "Log" }));
			yield* Effect.promise(() => waitFor(() => expect(view.writes).toHaveLength(1)));
			expect(view.writes[0]).toMatchObject({
				expectedRevision: 7,
				trackerId: "tracker-1",
				change: {
					revision: 0,
					kind: "entry",
					itemId: "alpha",
					occurredAt: backdated,
					answers: { again: true, note: "Third note" },
				},
			});
			expect(view.writes[0].change.id).toMatch(uuid);
			expect(view.writes[0].idempotencyKey).toMatch(uuid);
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByRole("dialog", { name: "Session" })).toBeNull()),
			);
		}),
	testTimeout,
);

it.live(
	"edits an entry without its own answer as the hint and keeps retired answers",
	() =>
		Effect.gen(function* () {
			const view = mountRecords();
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			fireEvent.click(yield* Effect.promise(() => screen.findByRole("radio", { name: "History" })));
			fireEvent.click(
				yield* Effect.promise(() => screen.findByRole("button", { name: /Second note/ })),
			);
			const form = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
			yield* Effect.promise(() => within(form).findByText("First note"));
			expect(view.reads).toContainEqual({
				entryId: "e1",
				itemId: "alpha",
				trackerId: "tracker-1",
				before: "2026-01-03T10:00:00.000Z",
			});
			expect(within(form).getByText("No longer asked")).toBeTruthy();
			expect(within(form).getByText("Historic")).toBeTruthy();
			fireEvent.change(within(form).getByRole("textbox", { name: "Note" }), {
				target: { value: "Corrected note" },
			});
			fireEvent.click(within(form).getByRole("button", { name: "Save changes" }));
			yield* Effect.promise(() => waitFor(() => expect(view.writes).toHaveLength(1)));
			expect(view.writes[0].change).toEqual({
				id: "e1",
				revision: 3,
				kind: "entry",
				itemId: "alpha",
				occurredAt: "2026-01-03T10:00:00.000Z",
				answers: { again: true, old: "Historic", note: "Corrected note" },
			});
		}),
	testTimeout,
);

it.live(
	"adds a typed item before logging its first entry",
	() =>
		Effect.gen(function* () {
			const view = mountRecords();
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			yield* Effect.promise(() => screen.findByRole("button", { name: "Alpha" }));
			fireEvent.click(screen.getByRole("button", { name: "Log" }));
			const form = dialog("Session");
			fireEvent.change(within(form).getByRole("searchbox", { name: "Subject" }), {
				target: { value: "Gamma" },
			});
			fireEvent.click(
				yield* Effect.promise(() => within(form).findByRole("button", { name: "Add “Gamma”" })),
			);
			expect(within(form).getByText("Gamma")).toBeTruthy();
			fireEvent.click(within(form).getByRole("radio", { name: "No" }));
			fireEvent.click(within(form).getByRole("button", { name: "Log" }));
			yield* Effect.promise(() => waitFor(() => expect(view.writes).toHaveLength(2)));
			const [item, entry] = view.writes.map((write) => write.change);
			expect(item).toMatchObject({ revision: 0, kind: "item", name: "Gamma" });
			expect(entry).toMatchObject({
				revision: 0,
				kind: "entry",
				itemId: item.id,
				answers: { again: false },
			});
			expect(view.reads.some((read) => read.before !== undefined)).toBe(false);
		}),
	testTimeout,
);
