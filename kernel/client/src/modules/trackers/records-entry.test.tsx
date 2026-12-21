import { expect } from "bun:test";

import type {
	TrackerDefinition,
	TrackerField,
} from "@ryot-io/contract/modules/applications/trackers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";

import { PhotoImages } from "./photo-service";
import { makePhotoQueue, memoryPhotoStore, PhotoQueue } from "./photo-storage";
import { type TrackerFocus, TrackerRecords } from "./records";
import type { TrackerPageData, TrackerRecordEntry, TrackerWriteInput } from "./records-service";
import { RecordConnectionContext } from "./records-sync";
import { testConnection } from "./records-sync.test-support";

const edge = { compact: false, intent: "none", owner: "kernel" } as const;
const chosenTime = new Date("2026-02-03T00:30").toISOString();

const definition: TrackerDefinition = {
	revision: 7,
	retired: false,
	id: "tracker-1",
	name: "Tracker",
	hintFieldId: null,
	itemName: "Subject",
	entryName: "Session",
	itemTypeId: "type-1",
	fields: [
		{ id: "list", options: [], name: "List", maximum: null, retired: false, kind: "ratings" },
		{ id: "old", options: [], kind: "text", maximum: null, retired: true, name: "Earlier" },
	],
};

const alpha = { id: "alpha", revision: 2, name: "Alpha", itemTypeId: "type-1" };

const rated: TrackerRecordEntry = {
	id: "e1",
	revision: 1,
	itemId: "alpha",
	itemName: "Alpha",
	trackerId: "tracker-1",
	occurredAt: "2026-01-01T08:00:00.000Z",
	answers: {
		list: {
			kind: "ratings",
			rows: [
				{ id: "r1", rating: 5, again: true, name: "Usual", favorite: true },
				{ id: "r2", again: null, name: "Side", rating: null, favorite: false },
			],
		},
	},
};

const written: TrackerRecordEntry = {
	id: "e2",
	revision: 3,
	itemId: "alpha",
	itemName: "Alpha",
	trackerId: "tracker-1",
	localDate: "2026-01-02",
	answers: { old: "1. Soup\n2. Bread" },
	occurredAt: "2026-01-02T22:00:00.000Z",
};

const page = (
	previous: null | TrackerRecordEntry,
	tracker: TrackerDefinition,
): TrackerPageData => ({
	items: [alpha],
	nextItems: null,
	nextEntries: null,
	definition: tracker,
	entries: [written, rated],
	previous: previous === null ? null : { ...previous },
});

const mountRecords = (focus?: TrackerFocus, fields?: readonly TrackerField[]) => {
	const writes: TrackerWriteInput[] = [];
	const tracker = fields === undefined ? definition : { ...definition, fields };
	const view = mountHostedTestScreen(
		<EdgeContext.Provider value={edge}>
			<TrackerRecords focus={focus} trackerId="tracker-1" />
		</EdgeContext.Provider>,
		{
			query: () => Effect.succeed({ data: {} }),
			layer: Layer.mergeAll(
				makeAuthenticatedApiStub({
					applications: {
						uploadPhoto: () => Effect.fail(new AuthenticatedApiError({ cause: "Connection lost" })),
						writeTracker: (_scope, request) =>
							Effect.sync(() => {
								writes.push(request.payload);
								return { revision: 1, change: null, id: request.payload.change.id };
							}),
						trackerPage: (_scope, request) =>
							Effect.succeed(
								page(
									request.query.before === undefined ? null : { ...rated, localDate: "2025-12-31" },
									tracker,
								),
							),
					},
				}),
				Layer.succeed(PhotoImages, {
					copy: () => Effect.die("unused"),
					thumbnail: () => Effect.succeed(new Blob(["thumb"], { type: "image/jpeg" })),
				}),
			),
		},
	);
	return { ...view, writes };
};

it.live(
	"shows the earlier order with its opinions and day without copying it, and records the chosen local day",
	() =>
		Effect.gen(function* () {
			const view = mountRecords();
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			yield* Effect.promise(() => view.advance(Date.parse("2026-03-01T00:00:00.000Z")));
			fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Alpha" })));
			const history = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Alpha" }));
			fireEvent.click(within(history).getByRole("button", { name: "Log" }));
			const form = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
			const order = yield* Effect.promise(() => within(form).findByRole("note"));
			expect(within(order).getByText("Last time, Dec 31, 2025")).toBeTruthy();
			expect(
				within(order)
					.getAllByRole("listitem")
					.map((item) => item.textContent),
			).toEqual(["Usual (5 of 5, again, favorite)", "Side"]);
			expect(within(form).queryByRole("textbox", { name: "Name of row 1" })).toBeNull();
			fireEvent.change(within(form).getByLabelText("When"), {
				target: { value: "2026-02-03T00:30" },
			});
			fireEvent.click(within(form).getByRole("button", { name: "Add row" }));
			fireEvent.click(
				within(within(form).getByRole("group", { name: "Rating for 1" })).getByRole("button", {
					name: "3 of 5",
				}),
			);
			fireEvent.click(within(form).getByRole("button", { name: "Log" }));
			yield* Effect.promise(() => within(form).findByText("Name each row."));
			fireEvent.click(within(form).getByRole("button", { name: "Remove 1" }));
			fireEvent.click(within(form).getByRole("button", { name: "Log" }));
			yield* Effect.promise(() => waitFor(() => expect(view.writes).toHaveLength(1)));
			expect(view.writes[0].change).toMatchObject({
				answers: {},
				kind: "entry",
				occurredAt: chosenTime,
				localDate: "2026-02-03",
			});
		}),
	testTimeout,
);

it.live(
	"imports reviewed rows from an earlier text answer and keeps that answer and its day",
	() =>
		Effect.gen(function* () {
			const view = mountRecords({ id: "e2", kind: "entry" });
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			const form = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
			fireEvent.click(within(form).getByRole("button", { name: "Use rows from Earlier" }));
			const review = within(form).getByRole("region", { name: "Use rows from Earlier" });
			expect(
				within(review)
					.getAllByRole("listitem")
					.map((item) => item.textContent),
			).toEqual(["Soup", "Bread"]);
			expect(within(form).queryByRole("textbox", { name: "Name of row 1" })).toBeNull();
			fireEvent.click(within(review).getByRole("button", { name: "Add 2 rows" }));
			expect(within(form).queryByRole("button", { name: "Use rows from Earlier" })).toBeNull();
			fireEvent.click(within(form).getByRole("button", { name: "Move Bread up" }));
			fireEvent.click(
				within(within(form).getByRole("group", { name: "Again for Soup" })).getByRole("button", {
					name: "No",
				}),
			);
			fireEvent.click(within(form).getByRole("button", { name: "Save changes" }));
			yield* Effect.promise(() => waitFor(() => expect(view.writes).toHaveLength(1)));
			expect(view.writes[0].change).toMatchObject({
				id: "e2",
				revision: 3,
				kind: "entry",
				itemId: "alpha",
				localDate: "2026-01-02",
				occurredAt: "2026-01-02T22:00:00.000Z",
				answers: {
					old: "1. Soup\n2. Bread",
					list: {
						kind: "ratings",
						rows: [
							{ again: null, rating: null, name: "Bread", favorite: false },
							{ name: "Soup", again: false, rating: null, favorite: false },
						],
					},
				},
			});
		}),
	testTimeout,
);

const photoField = (id: string, name: string): TrackerField => ({
	id,
	name,
	options: [],
	maximum: null,
	retired: false,
	kind: "photos",
});

it.live(
	"keeps an entry from saving until every photo field's failed uploads are removed",
	() =>
		Effect.gen(function* () {
			const view = mountRecords(undefined, [
				photoField("front", "Front"),
				photoField("back", "Back"),
			]);
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Alpha" })));
			const history = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Alpha" }));
			fireEvent.click(within(history).getByRole("button", { name: "Log" }));
			const form = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
			for (const name of ["Front", "Back"]) {
				const group = within(form).getByRole("group", { name });
				fireEvent.click(within(group).getByRole("button", { name: "Add photo" }));
				const input = document.body.querySelector<HTMLInputElement>("input[type=file]");
				Object.defineProperty(input, "files", {
					value: { length: 1, item: () => new File(["abc"], "a.png", { type: "image/png" }) },
				});
				fireEvent.change(input ?? document.body);
				yield* Effect.promise(() => within(group).findByRole("button", { name: "Remove photo 1" }));
			}

			const unsettled = "Wait for photos to finish uploading, or remove any that couldn't upload.";
			fireEvent.click(within(form).getByRole("button", { name: "Log" }));
			yield* Effect.promise(() => within(form).findByText(unsettled));
			fireEvent.click(
				within(within(form).getByRole("group", { name: "Front" })).getByRole("button", {
					name: "Remove photo 1",
				}),
			);
			fireEvent.click(within(form).getByRole("button", { name: "Log" }));
			expect(within(form).getByText(unsettled)).toBeDefined();
			expect(view.writes).toEqual([]);

			fireEvent.click(
				within(within(form).getByRole("group", { name: "Back" })).getByRole("button", {
					name: "Remove photo 1",
				}),
			);
			expect(within(form).queryByText(unsettled)).toBeNull();
			fireEvent.click(within(form).getByRole("button", { name: "Log" }));
			yield* Effect.promise(() => waitFor(() => expect(view.writes).toHaveLength(1)));
			expect(view.writes[0].change).toMatchObject({ answers: {}, kind: "entry" });
		}),
	testTimeout,
);

it.live(
	"sends an entry logged offline with a photo only after that photo uploads",
	() =>
		Effect.gen(function* () {
			const events: string[] = [];
			const writes: TrackerWriteInput[] = [];
			const network = testConnection(false);
			const tracker = { ...definition, fields: [photoField("shots", "Shots")] };
			const view = mountHostedTestScreen(
				<RecordConnectionContext value={network}>
					<EdgeContext.Provider value={edge}>
						<TrackerRecords trackerId="tracker-1" />
					</EdgeContext.Provider>
				</RecordConnectionContext>,
				{
					query: () => Effect.succeed({ data: {} }),
					layer: Layer.mergeAll(
						makeAuthenticatedApiStub({
							applications: {
								trackerPage: () => Effect.succeed(page(null, tracker)),
								uploadPhoto: (_scope, request) =>
									Effect.sync(() => {
										events.push("photo");
										return { id: request.payload.id };
									}),
								writeTracker: (_scope, request) =>
									Effect.sync(() => {
										events.push("write");
										writes.push(request.payload);
										return { revision: 1, change: null, id: request.payload.change.id };
									}),
							},
						}),
						Layer.succeed(PhotoImages, {
							copy: () => Effect.die("unused"),
							thumbnail: () => Effect.succeed(new Blob(["thumb"], { type: "image/jpeg" })),
						}),
						Layer.succeed(PhotoQueue, makePhotoQueue(memoryPhotoStore(), network.online)),
					),
				},
			);
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Alpha" })));
			const history = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Alpha" }));
			fireEvent.click(within(history).getByRole("button", { name: "Log" }));
			const form = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
			const group = within(form).getByRole("group", { name: "Shots" });
			fireEvent.click(within(group).getByRole("button", { name: "Add photo" }));
			const input = document.body.querySelector<HTMLInputElement>("input[type=file]");
			Object.defineProperty(input, "files", {
				value: { length: 1, item: () => new File(["abc"], "a.png", { type: "image/png" }) },
			});
			fireEvent.change(input ?? document.body);
			yield* Effect.promise(() =>
				within(group).findByText("This photo uploads when you're back online."),
			);
			fireEvent.click(within(form).getByRole("button", { name: "Log" }));
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByRole("dialog", { name: "Session" })).toBeNull()),
			);
			expect(events).toEqual([]);
			network.set(true);
			yield* Effect.promise(() => waitFor(() => expect(events).toEqual(["photo", "write"])));
			expect(writes[0].change).toMatchObject({
				kind: "entry",
				answers: { shots: { kind: "photos", ids: [expect.any(String)] } },
			});
		}),
	testTimeout,
);
