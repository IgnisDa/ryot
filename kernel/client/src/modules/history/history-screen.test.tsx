import { expect } from "bun:test";

import type {
	EraseNote,
	HistoryRow,
	PersonalNotes,
} from "@ryot-io/contract/modules/applications/history";
import { ApplicationConflict } from "@ryot-io/contract/modules/applications/schemas";
import { assert } from "@ryot-io/testing/assert";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import type { CaptureRecovery } from "#/modules/background-submissions/recovery";
import type { BackgroundSubmissionTray } from "#/modules/background-submissions/service";
import { BackgroundSubmissionsContext } from "#/modules/background-submissions/tray";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";

import { HistoryScreen } from "./history-screen";
import type { HistoryInput, HistoryPageData } from "./service";

const edge = { compact: false, intent: "none", owner: "kernel" } as const;

const row = (key: string, title: string, overrides: Partial<HistoryRow> = {}): HistoryRow => ({
	key,
	title,
	href: null,
	item: null,
	event: null,
	details: [],
	label: "Movies",
	dateOnly: false,
	source: "recorded",
	occurredAt: "2026-11-01T12:00:00.000Z",
	...overrides,
});

const day = (name: string) => {
	const section = screen.getByRole("heading", { name }).closest("section");
	assert(section !== null);
	return within(section);
};

const mountHistory = (
	page: (input: HistoryInput) => HistoryPageData,
	options: {
		readonly entryKey?: string;
		readonly tray?: BackgroundSubmissionTray;
		readonly updateNotes?: (payload: PersonalNotes) => PersonalNotes;
		readonly eraseNote?: (payload: typeof EraseNote.Type) => undefined | AuthenticatedApiError;
	} = {},
) => {
	const reads: HistoryInput[] = [];
	const view = mountHostedTestScreen(
		<EdgeContext.Provider value={edge}>
			<BackgroundSubmissionsContext value={options.tray ?? null}>
				<HistoryScreen entryKey={options.entryKey} />
			</BackgroundSubmissionsContext>
		</EdgeContext.Provider>,
		{
			query: () => Effect.succeed({ data: {} }),
			routes: { "/e/dune": <p>Dune page</p>, "/history": <p>History page</p> },
			layer: makeApplicationsApi({
				history: (_scope, request) =>
					Effect.sync(() => {
						reads.push(request.query);
						return page(request.query);
					}),
				updateNotes: (_scope, request) =>
					Effect.sync(() => {
						const update = options.updateNotes;
						if (update === undefined) {
							throw new Error("Unexpected notes update");
						}
						return update(request.payload);
					}),
				eraseNote: (_scope, request) =>
					Effect.suspend(() => {
						const erase = options.eraseNote;
						if (erase === undefined) {
							return Effect.die("Unexpected erase");
						}
						const failure = erase(request.payload);
						return failure === undefined
							? Effect.succeed({ erased: true as const })
							: Effect.fail(failure);
					}),
			}),
		},
	);
	return { view, reads };
};

it.live("groups entries by day and continues from the cursor", () =>
	Effect.gen(function* () {
		const { view, reads } = mountHistory((input) =>
			input.cursor === undefined
				? {
						nextCursor: "next",
						entries: [
							row("dune", "Dune"),
							row("arrival", "Arrival", { source: "imported", label: "Imported movies" }),
						],
					}
				: {
						nextCursor: null,
						entries: [
							row("arrival", "Arrival", { source: "imported", label: "Imported movies" }),
							row("streak", "Reading streak", {
								dateOnly: true,
								label: "Books",
								source: "calculated",
								occurredAt: "2026-10-31T00:00:00.000Z",
							}),
							row("kept", "Kept note", { occurredAt: null, source: "detached" }),
						],
					},
		);
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() => screen.findByRole("button", { name: "Dune" }));
		expect(day("Nov 1, 2026").getByText("Imported")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Load more" }));
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Date unknown" }));
		expect(screen.getAllByRole("button", { name: "Arrival" })).toHaveLength(1);
		expect(day("Oct 31, 2026").getByText("Calculated")).toBeTruthy();
		expect(screen.getByText("Entry deleted")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
		expect(reads).toEqual([{}, { cursor: "next" }]);
	}),
);

it.live("places an entry on its recorded local date", () =>
	Effect.gen(function* () {
		const { view } = mountHistory(() => ({
			nextCursor: null,
			entries: [
				row("visit", "Visit", {
					dateOnly: true,
					localDate: "2026-10-30",
					occurredAt: "2026-11-01T00:00:00.000Z",
				}),
			],
		}));
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() => screen.findByRole("button", { name: "Visit" }));
		expect(day("Oct 30, 2026").getByRole("button", { name: "Visit" })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Visit" }));
		const dialog = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Visit" }));
		expect(within(dialog).getByText("October 30, 2026")).toBeTruthy();
	}),
);

it.live("searches and filters by where entries came from", () =>
	Effect.gen(function* () {
		const { view, reads } = mountHistory((input) => ({
			nextCursor: null,
			entries: input.source === "imported" ? [] : [row("dune", "Dune")],
		}));
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() => screen.findByRole("button", { name: "Dune" }));
		fireEvent.change(screen.getByRole("searchbox", { name: "Search" }), {
			target: { value: " dune " },
		});
		yield* Effect.promise(() =>
			waitFor(() => expect(reads.at(-1)).toEqual({ search: "dune" }), { timeout: 2000 }),
		);
		fireEvent.click(screen.getByRole("radio", { name: "Imported" }));
		yield* Effect.promise(() => screen.findByText("No matching entries"));
		expect(reads.at(-1)).toEqual({ search: "dune", source: "imported" });
	}),
);

it.live("opens an entry's details and its original", () =>
	Effect.gen(function* () {
		const { view } = mountHistory(() => ({
			nextCursor: null,
			entries: [
				row("dune", "Dune", { href: "/e/dune", details: [{ label: "Runtime", value: "155 min" }] }),
			],
		}));
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Dune" })));
		const dialog = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Dune" }));
		expect(within(dialog).getByText("Runtime")).toBeTruthy();
		expect(within(dialog).getByText("155 min")).toBeTruthy();
		const original = within(dialog).getByRole("link", { name: "Open original" });
		expect(original.getAttribute("href")).toBe("/e/dune");
		fireEvent.click(original);
		yield* Effect.promise(() => screen.findByText("Dune page"));
	}),
);

it.live("shows an evidence link's entry on its own and leads back to all history", () =>
	Effect.gen(function* () {
		const { view, reads } = mountHistory(
			() => ({
				nextCursor: null,
				entries: [row("dune", "Dune", { details: [{ label: "Runtime", value: "155 min" }] })],
			}),
			{ entryKey: "dune" },
		);
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() => screen.findByRole("heading", { level: 2, name: "Dune" }));
		expect(screen.getByText("155 min")).toBeTruthy();
		expect(screen.queryByRole("searchbox")).toBeNull();
		expect(reads).toEqual([{ key: "dune" }]);
		fireEvent.click(screen.getByRole("link", { name: "All history" }));
		yield* Effect.promise(() => screen.findByText("History page"));
	}),
);

it.live("says when an evidence link's entry no longer exists", () =>
	Effect.gen(function* () {
		const { view } = mountHistory(() => ({ entries: [], nextCursor: null }), { entryKey: "gone" });
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() => screen.findByText("Entry not found"));
	}),
);

it.live("keeps an open entry's notes in place while history refreshes after saving", () =>
	Effect.gen(function* () {
		yield* Effect.addFinalizer(() => Effect.sync(() => sessionStorage.clear()));
		let event: PersonalNotes = {
			answers: {},
			revision: 1,
			recordRevision: 1,
			target: { kind: "event", id: "viewing-a" },
			fields: [
				{ id: "mood", options: [], name: "Mood", kind: "text", maximum: null, retired: false },
			],
		};
		const { view, reads } = mountHistory(
			() => ({ nextCursor: null, entries: [row("dune", "Dune", { event })] }),
			{
				updateNotes: (payload) => {
					event = { ...payload, revision: payload.revision + 1 };
					return event;
				},
			},
		);
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Dune" })));
		const dialog = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Dune" }));
		const mood = yield* Effect.promise(() =>
			within(dialog).findByRole("textbox", { name: "Mood" }),
		);
		fireEvent.change(mood, { target: { value: "Calm" } });
		fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
		yield* Effect.promise(() => waitFor(() => expect(reads).toHaveLength(2)));
		yield* Effect.promise(() =>
			waitFor(() => expect(within(dialog).queryByText("Unsaved changes")).toBeNull()),
		);
		expect(screen.getByRole("dialog", { name: "Dune" })).toBe(dialog);
		expect(within(dialog).getByRole("textbox", { name: "Mood" })).toBe(mood);
		expect(mood).toHaveProperty("value", "Calm");
	}),
);

it.live("erases a deleted entry's notes only after confirmation", () =>
	Effect.gen(function* () {
		const erased: (typeof EraseNote.Type)[] = [];
		const { view, reads } = mountHistory(
			() => ({
				nextCursor: null,
				entries:
					erased.length === 0
						? [row("n:kept", "Kept note", { source: "detached", detachedRevision: 3 })]
						: [],
			}),
			{ eraseNote: (payload) => void erased.push(payload) },
		);
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Kept note" })),
		);
		const dialog = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Kept note" }));
		fireEvent.click(within(dialog).getByRole("button", { name: "Erase notes" }));
		const confirmation = yield* Effect.promise(() =>
			screen.findByRole("alertdialog", { name: "Erase these notes?" }),
		);
		expect(erased).toEqual([]);
		fireEvent.click(within(confirmation).getByRole("button", { name: "Erase notes" }));
		yield* Effect.promise(() => screen.findByText("Nothing recorded yet"));
		expect(erased).toEqual([{ revision: 3, key: "n:kept" }]);
		expect(reads).toHaveLength(2);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.queryByRole("alertdialog")).toBeNull();
	}),
);

it.live("keeps the confirmation open when the notes changed before erasing", () =>
	Effect.gen(function* () {
		const { view } = mountHistory(
			() => ({
				nextCursor: null,
				entries: [row("n:kept", "Kept note", { source: "detached", detachedRevision: 3 })],
			}),
			{
				eraseNote: () =>
					new AuthenticatedApiError({
						cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
					}),
			},
		);
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Kept note" })),
		);
		const dialog = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Kept note" }));
		fireEvent.click(within(dialog).getByRole("button", { name: "Erase notes" }));
		const confirmation = yield* Effect.promise(() =>
			screen.findByRole("alertdialog", { name: "Erase these notes?" }),
		);
		fireEvent.click(within(confirmation).getByRole("button", { name: "Erase notes" }));
		yield* Effect.promise(() =>
			within(confirmation).findByText("These notes changed somewhere else."),
		);
		expect(dialog.isConnected).toBe(true);
	}),
);

it.live("offers no erase for notes whose entry still exists", () =>
	Effect.gen(function* () {
		const { view } = mountHistory(() => ({
			nextCursor: null,
			entries: [row("dune", "Dune", { source: "personal" })],
		}));
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Dune" })));
		const dialog = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Dune" }));
		expect(within(dialog).queryByRole("button", { name: "Erase notes" })).toBeNull();
	}),
);

const mood = {
	id: "mood",
	options: [],
	name: "Mood",
	kind: "text",
	maximum: null,
	retired: false,
} as const;

const recovery: CaptureRecovery = {
	title: "Dune",
	fields: [mood],
	id: "submission-1",
	answers: { mood: "Calm" },
	savedAt: "2026-11-01T12:00:00.000Z",
};

const recoveryTray = (recoveries: readonly CaptureRecovery[]) => {
	const released: string[] = [];
	const listeners = new Set<() => void>();
	let snapshot = { recoveries, entries: [], announcement: undefined };
	const tray: BackgroundSubmissionTray = {
		retry: () => false,
		reserve: () => undefined,
		dismiss: () => undefined,
		dispose: () => undefined,
		getSnapshot: () => snapshot,
		subscribe: (listener) => {
			listeners.add(listener);
			return () => void listeners.delete(listener);
		},
		releaseRecovery: (id) => {
			released.push(id);
			snapshot = { ...snapshot, recoveries: snapshot.recoveries.filter((kept) => kept.id !== id) };
			for (const listener of listeners) {
				listener();
			}
		},
	};
	return { tray, released };
};

const viewing = (fields: PersonalNotes["fields"]): PersonalNotes => ({
	fields,
	answers: {},
	revision: 1,
	recordRevision: 1,
	target: { kind: "event", id: "viewing-a" },
});

it.live("uses unconfirmed answers on a matching entry only when the person saves them", () =>
	Effect.gen(function* () {
		yield* Effect.addFinalizer(() => Effect.sync(() => sessionStorage.clear()));
		const saved: PersonalNotes[] = [];
		const { tray, released } = recoveryTray([recovery]);
		const { view, reads } = mountHistory(
			() => ({
				nextCursor: null,
				entries: [row("dune", "Dune", { event: viewing([mood]) }), row("arrival", "Arrival")],
			}),
			{
				tray,
				updateNotes: (payload) => {
					saved.push(payload);
					return { ...payload, revision: payload.revision + 1 };
				},
			},
		);
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const title = yield* Effect.promise(() => screen.findByText("Answers that might not be saved"));
		const notice = title.parentElement;
		assert(notice !== null);
		expect(within(notice).getByText("Calm")).toBeTruthy();
		fireEvent.click(within(notice).getByRole("button", { name: "Find entry" }));
		expect(screen.getByRole("searchbox", { name: "Search" })).toHaveProperty("value", "Dune");
		yield* Effect.promise(() => waitFor(() => expect(reads.at(-1)).toEqual({ search: "Dune" })));

		fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Dune" })));
		const dialog = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Dune" }));
		const field = yield* Effect.promise(() =>
			within(dialog).findByRole("textbox", { name: "Mood" }),
		);
		expect(field).toHaveProperty("value", "");
		fireEvent.click(within(dialog).getByRole("button", { name: "Use these answers" }));
		expect(field).toHaveProperty("value", "Calm");
		expect(saved).toEqual([]);
		expect(released).toEqual([]);

		fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
		yield* Effect.promise(() => waitFor(() => expect(released).toEqual(["submission-1"])));
		expect(saved.map(({ answers }) => answers)).toEqual([{ mood: "Calm" }]);
		expect(screen.queryByText("Answers that might not be saved")).toBeNull();
	}),
);

it.live("offers unconfirmed answers only on entries asking the same questions", () =>
	Effect.gen(function* () {
		const { tray, released } = recoveryTray([recovery]);
		const energy = { ...mood, id: "energy", name: "Energy" };
		const { view } = mountHistory(
			() => ({ nextCursor: null, entries: [row("dune", "Dune", { event: viewing([energy]) })] }),
			{ tray },
		);
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Dune" })));
		const dialog = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Dune" }));
		yield* Effect.promise(() => within(dialog).findByRole("textbox", { name: "Energy" }));
		expect(within(dialog).queryByRole("button", { name: "Use these answers" })).toBeNull();
		fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));

		fireEvent.click(screen.getByRole("button", { name: "Discard" }));
		expect(released).toEqual(["submission-1"]);
		yield* Effect.promise(() =>
			waitFor(() => expect(screen.queryByText("Answers that might not be saved")).toBeNull()),
		);
	}),
);
