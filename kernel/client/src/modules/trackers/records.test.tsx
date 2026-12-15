import { expect } from "bun:test";

import {
	ApplicationConflict,
	type FormPreset,
} from "@ryot-io/contract/modules/applications/schemas";
import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";

import { PhotoImages } from "./photo-service";
import { type TrackerFocus, TrackerRecords } from "./records";
import type {
	TrackerPageData,
	TrackerPageInput,
	TrackerRecordEntry,
	TrackerWriteInput,
	TrackerWriteResult,
} from "./records-service";
import { RecordConnectionContext } from "./records-sync";
import { testConnection } from "./records-sync.test-support";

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

const pageFor = (
	query: TrackerPageInput,
	latest: readonly TrackerRecordEntry[],
): TrackerPageData => {
	if (query.focusEntry !== undefined) {
		const focused = latest.filter(({ id }) => id === query.focusEntry);
		return {
			definition,
			previous: null,
			nextItems: null,
			entries: focused,
			nextEntries: null,
			items: [alpha, beta].filter(({ id }) => focused.some(({ itemId }) => itemId === id)),
		};
	}
	const scoped = entries.filter(
		(entry) => query.itemId === undefined || entry.itemId === query.itemId,
	);
	const before = query.before;
	const previous =
		query.itemId === undefined || before === undefined
			? undefined
			: scoped.find((entry) => entry.id !== query.entryId && entry.occurredAt < before);
	let items = query.offset === 1 ? [beta] : [alpha];
	if (query.itemId !== undefined) {
		items = [alpha, beta].filter(({ id }) => id === query.itemId);
	}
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

const mountRecords = (
	write: (
		input: TrackerWriteInput,
		attempt: number,
	) => Effect.Effect<TrackerWriteResult, AuthenticatedApiError> = (input) =>
		Effect.succeed({ revision: 1, change: null, id: input.change.id }),
	focus?: TrackerFocus,
	presets: readonly FormPreset[] = [],
	options: {
		readonly latest?: readonly TrackerRecordEntry[];
		readonly connection?: ReturnType<typeof testConnection>;
	} = {},
) => {
	const reads: TrackerPageInput[] = [];
	const writes: TrackerWriteInput[] = [];
	const focused: string[] = [];
	const view = mountHostedTestScreen(
		<RecordConnectionContext value={options.connection ?? testConnection(true)}>
			<EdgeContext.Provider value={edge}>
				<TrackerRecords
					focus={focus}
					trackerId="tracker-1"
					onFocused={() => focused.push(focus?.kind ?? "none")}
				/>
			</EdgeContext.Provider>
		</RecordConnectionContext>,
		{
			query: () => Effect.succeed({ data: {} }),
			layer: Layer.mergeAll(
				Layer.succeed(PhotoImages, {
					copy: () => Effect.die("unused"),
					thumbnail: () => Effect.die("unused"),
				}),
				makeApplicationsApi({
					writeTracker: (_scope, request) =>
						Effect.suspend(() => {
							writes.push(request.payload);
							return write(request.payload, writes.length);
						}),
					trackerPage: (_scope, request) =>
						Effect.sync(() => {
							reads.push(request.query);
							return pageFor(request.query, options.latest ?? entries);
						}),
					arrangement: () =>
						Effect.succeed({
							active: [],
							catalog: [],
							revision: 1,
							selection: null,
							applicationId: "application-1",
							forms: [{ presets, scope: "entry", key: "t:tracker-1" }],
						}),
				}),
			),
		},
	);
	return { ...view, reads, writes, focused };
};

const dialog = (name: string) => screen.getByRole("dialog", { name });

const presets: readonly FormPreset[] = [
	{
		id: "quick",
		name: "Quick",
		rules: [{ when: null, hidden: true, initial: null, required: false, fieldId: "note" }],
	},
	{
		id: "default",
		name: "Usual",
		rules: [
			{ when: null, initial: true, hidden: false, required: true, fieldId: "again" },
			{
				initial: null,
				hidden: false,
				required: false,
				fieldId: "note",
				when: { value: true, fieldId: "again" },
			},
		],
	},
];

const checked = (radio: HTMLElement) => radio.getAttribute("aria-checked");

const openLog = (view: ReturnType<typeof mountRecords>) =>
	Effect.gen(function* () {
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() => view.advance(Date.parse("2026-03-01T00:00:00.000Z")));
		fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Alpha" })));
		const history = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Alpha" }));
		fireEvent.click(within(history).getByRole("button", { name: "Log" }));
		return yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
	});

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
	"edits an entry with every question, without its own answer as the hint, keeping retired answers",
	() =>
		Effect.gen(function* () {
			const view = mountRecords(undefined, undefined, presets);
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			fireEvent.click(yield* Effect.promise(() => screen.findByRole("radio", { name: "History" })));
			const [edit] = yield* Effect.promise(() =>
				screen.findAllByRole("button", { name: /^Edit Alpha/ }),
			);
			fireEvent.click(edit);
			const form = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
			yield* Effect.promise(() => within(form).findByText("First note"));
			expect(view.reads).toContainEqual({
				entryId: "e1",
				itemId: "alpha",
				trackerId: "tracker-1",
				before: "2026-01-03T10:00:00.000Z",
			});
			expect(within(form).getByText("No longer asked")).toBeTruthy();
			expect(within(form).queryByRole("radiogroup", { name: "Questions" })).toBeNull();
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
	"logs through the default questions, keeping the earlier answer in view while its field is skipped",
	() =>
		Effect.gen(function* () {
			const view = mountRecords(undefined, undefined, presets);
			const form = yield* openLog(view);
			const choices = within(form).getByRole("radiogroup", { name: "Questions" });
			expect(
				within(choices)
					.getAllByRole("radio")
					.map((radio) => radio.getAttribute("aria-label")),
			).toEqual(["Default", "Quick", "All questions"]);
			expect(checked(within(choices).getByRole("radio", { name: "Default" }))).toBe("true");
			expect(checked(within(form).getByRole("radio", { name: "Yes" }))).toBe("true");
			yield* Effect.promise(() => within(form).findByText("Second note"));
			fireEvent.change(within(form).getByRole("textbox", { name: "Note" }), {
				target: { value: "Not asked" },
			});
			fireEvent.click(within(form).getByRole("radio", { name: "No" }));
			expect(within(form).queryByRole("textbox", { name: "Note" })).toBeNull();
			expect(within(form).getByText("Second note")).toBeTruthy();
			fireEvent.click(within(form).getByRole("button", { name: "Clear Again" }));
			fireEvent.click(within(form).getByRole("button", { name: "Log" }));
			yield* Effect.promise(() => within(form).findByText("Add an answer."));
			expect(view.writes).toEqual([]);
			fireEvent.click(within(form).getByRole("radio", { name: "No" }));
			fireEvent.click(within(form).getByRole("button", { name: "Log" }));
			yield* Effect.promise(() => waitFor(() => expect(view.writes).toHaveLength(1)));
			expect(view.writes[0].change).toMatchObject({
				kind: "entry",
				itemId: "alpha",
				presetId: "default",
				answers: { again: false },
			});
			expect(view.writes[0].change).not.toHaveProperty("answers.note");
		}),
	testTimeout,
);

it.live(
	"logs every question without defaults or required answers",
	() =>
		Effect.gen(function* () {
			const view = mountRecords(undefined, undefined, presets);
			const form = yield* openLog(view);
			fireEvent.click(within(form).getByRole("radio", { name: "All questions" }));
			expect(checked(within(form).getByRole("radio", { name: "Yes" }))).toBe("false");
			expect(within(form).getByRole("textbox", { name: "Note" })).toBeTruthy();
			fireEvent.click(within(form).getByRole("button", { name: "Log" }));
			yield* Effect.promise(() => waitFor(() => expect(view.writes).toHaveLength(1)));
			expect(view.writes[0].change).toMatchObject({ answers: {}, kind: "entry" });
			expect(view.writes[0].change).not.toHaveProperty("presetId");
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

const draftKeys = () =>
	Object.keys(localStorage).filter((key) => key.startsWith("ryot:tracker-drafts:"));

const forgetDrafts = Effect.addFinalizer(() => Effect.sync(() => localStorage.clear()));

const remount = (
	view: ReturnType<typeof mountRecords>,
	write?: Parameters<typeof mountRecords>[0],
) =>
	Effect.gen(function* () {
		yield* Effect.promise(view.dispose);
		const next = mountRecords(write);
		yield* Effect.addFinalizer(() => Effect.promise(next.dispose));
		return next;
	});

const noticeFor = (text: string) =>
	Effect.map(
		Effect.promise(() => screen.findByText(text)),
		(message) => {
			const notice = message.closest("[role]");
			if (!(notice instanceof HTMLElement)) {
				throw new Error(`No notice holds “${text}”`);
			}
			return notice;
		},
	);

it.live(
	"resumes an unfinished entry after a reload and forgets it once logged",
	() =>
		Effect.gen(function* () {
			yield* forgetDrafts;
			const first = mountRecords();
			fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Alpha" })));
			const history = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Alpha" }));
			fireEvent.click(within(history).getByRole("button", { name: "Log" }));
			const form = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
			fireEvent.change(within(form).getByRole("textbox", { name: "Note" }), {
				target: { value: "Draft note" },
			});
			fireEvent.click(within(form).getAllByRole("button", { name: "Close" })[0]);
			const view = yield* remount(first);
			const notice = yield* noticeFor("You didn't finish an entry for Alpha.");
			fireEvent.click(within(notice).getByRole("button", { name: "Resume" }));
			const resumed = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
			expect(within(resumed).getByRole("textbox", { name: "Note" })).toHaveProperty(
				"value",
				"Draft note",
			);
			fireEvent.click(within(resumed).getByRole("button", { name: "Log" }));
			yield* Effect.promise(() => waitFor(() => expect(view.writes).toHaveLength(1)));
			expect(view.writes[0].change).toMatchObject({
				kind: "entry",
				itemId: "alpha",
				answers: { note: "Draft note" },
			});
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByRole("dialog", { name: "Session" })).toBeNull()),
			);
			expect(screen.queryByText("You didn't finish an entry for Alpha.")).toBeNull();
			expect(draftKeys()).toEqual([]);
		}),
	testTimeout,
);

it.live(
	"resumes an unfinished entry with the shortcut it was started from",
	() =>
		Effect.gen(function* () {
			yield* forgetDrafts;
			const first = mountRecords(undefined, undefined, presets);
			const form = yield* openLog(first);
			fireEvent.click(within(form).getByRole("radio", { name: "Quick" }));
			expect(within(form).queryByRole("textbox", { name: "Note" })).toBeNull();
			fireEvent.click(within(form).getByRole("radio", { name: "Yes" }));
			fireEvent.click(within(form).getAllByRole("button", { name: "Close" })[0]);
			yield* Effect.promise(first.dispose);
			const view = mountRecords(undefined, undefined, presets);
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			const notice = yield* noticeFor("You didn't finish an entry for Alpha.");
			fireEvent.click(within(notice).getByRole("button", { name: "Resume" }));
			const resumed = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
			expect(checked(within(resumed).getByRole("radio", { name: "Quick" }))).toBe("true");
			fireEvent.click(within(resumed).getByRole("button", { name: "Log" }));
			yield* Effect.promise(() => waitFor(() => expect(view.writes).toHaveLength(1)));
			expect(view.writes[0].change).toMatchObject({ presetId: "quick", answers: { again: true } });
		}),
	testTimeout,
);

it.live(
	"discards an unfinished entry on request",
	() =>
		Effect.gen(function* () {
			yield* forgetDrafts;
			const first = mountRecords();
			yield* Effect.promise(() => screen.findByRole("button", { name: "Alpha" }));
			fireEvent.click(screen.getByRole("button", { name: "Log" }));
			const form = dialog("Session");
			fireEvent.change(within(form).getByRole("textbox", { name: "Note" }), {
				target: { value: "Scratch" },
			});
			fireEvent.click(within(form).getAllByRole("button", { name: "Close" })[0]);
			yield* remount(first);
			const notice = yield* noticeFor("You didn't finish an entry.");
			fireEvent.click(within(notice).getByRole("button", { name: "Discard" }));
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByText("You didn't finish an entry.")).toBeNull()),
			);
			expect(draftKeys()).toEqual([]);
		}),
	testTimeout,
);

it.live(
	"resends an interrupted save after a reload and lets the person retry it with the exact same write",
	() =>
		Effect.gen(function* () {
			yield* forgetDrafts;
			const first = mountRecords(() => Effect.never);
			fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Alpha" })));
			const history = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Alpha" }));
			fireEvent.click(within(history).getByRole("button", { name: "Log" }));
			const form = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
			fireEvent.change(within(form).getByRole("textbox", { name: "Note" }), {
				target: { value: "Kept note" },
			});
			fireEvent.click(within(form).getByRole("button", { name: "Log" }));
			yield* Effect.promise(() => waitFor(() => expect(first.writes).toHaveLength(1)));
			const sent = first.writes[0];
			const view = yield* remount(first, (input, attempt) =>
				attempt === 1
					? Effect.fail(new AuthenticatedApiError({ cause: "Connection lost" }))
					: Effect.succeed({ revision: 1, change: null, id: input.change.id }),
			);
			const notice = yield* noticeFor("An entry for Alpha may not have been saved.");
			expect(view.writes).toEqual([sent]);
			fireEvent.click(within(notice).getByRole("button", { name: "Resume" }));
			const resumed = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
			expect(within(resumed).getByText("Couldn't confirm the save. Try again.")).toBeTruthy();
			fireEvent.click(within(resumed).getByRole("button", { name: "Try again" }));
			yield* Effect.promise(() => waitFor(() => expect(view.writes).toEqual([sent, sent])));
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByRole("dialog", { name: "Session" })).toBeNull()),
			);
			expect(screen.queryByText("An entry for Alpha may not have been saved.")).toBeNull();
			expect(draftKeys()).toEqual([]);
		}),
	testTimeout,
);

it.live(
	"finishes a new item's first entry after an interruption without adding the item twice",
	() =>
		Effect.gen(function* () {
			yield* forgetDrafts;
			const first = mountRecords((input) =>
				input.change.kind === "item"
					? Effect.succeed({ revision: 1, change: null, id: input.change.id })
					: Effect.never,
			);
			yield* Effect.promise(() => screen.findByRole("button", { name: "Alpha" }));
			fireEvent.click(screen.getByRole("button", { name: "Log" }));
			const form = dialog("Session");
			fireEvent.change(within(form).getByRole("searchbox", { name: "Subject" }), {
				target: { value: "Gamma" },
			});
			fireEvent.click(
				yield* Effect.promise(() => within(form).findByRole("button", { name: "Add “Gamma”" })),
			);
			fireEvent.click(within(form).getByRole("radio", { name: "No" }));
			fireEvent.click(within(form).getByRole("button", { name: "Log" }));
			yield* Effect.promise(() => waitFor(() => expect(first.writes).toHaveLength(2)));
			const entry = first.writes[1];
			const view = yield* remount(first);
			yield* Effect.promise(() => waitFor(() => expect(view.writes).toEqual([entry])));
			yield* Effect.promise(() => waitFor(() => expect(draftKeys()).toEqual([])));
			expect(screen.queryByText(/Gamma/)).toBeNull();
		}),
	testTimeout,
);

const stale = () =>
	Effect.fail(
		new AuthenticatedApiError({
			cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
		}),
	);

const theirs: TrackerRecordEntry = { ...entries[0], revision: 4, answers: { note: "Their note" } };

const editFirst = (note: string) =>
	Effect.gen(function* () {
		fireEvent.click(yield* Effect.promise(() => screen.findByRole("radio", { name: "History" })));
		const [edit] = yield* Effect.promise(() =>
			screen.findAllByRole("button", { name: /^Edit Alpha/ }),
		);
		fireEvent.click(edit);
		const form = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
		fireEvent.change(within(form).getByRole("textbox", { name: "Note" }), {
			target: { value: note },
		});
		fireEvent.click(within(form).getByRole("button", { name: "Save changes" }));
		return form;
	});

it.live(
	"keeps an entry logged offline on this device and sends that exact write once back online",
	() =>
		Effect.gen(function* () {
			yield* forgetDrafts;
			const network = testConnection(false);
			const view = mountRecords(undefined, undefined, [], { connection: network });
			const form = yield* openLog(view);
			fireEvent.change(within(form).getByRole("textbox", { name: "Note" }), {
				target: { value: "Offline note" },
			});
			fireEvent.click(within(form).getByRole("button", { name: "Log" }));
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByRole("dialog", { name: "Session" })).toBeNull()),
			);
			fireEvent.click(within(dialog("Alpha")).getAllByRole("button", { name: "Close" })[0]);
			const notice = yield* noticeFor("An entry for Alpha will be sent when you're back online.");
			expect(view.writes).toEqual([]);
			fireEvent.click(within(notice).getByRole("button", { name: "Resume" }));
			const resumed = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
			expect(
				within(resumed).getByText(
					"You're offline. This entry is kept on this device and will be sent when you're back online.",
				),
			).toBeTruthy();
			fireEvent.click(within(resumed).getAllByRole("button", { name: "Close" })[0]);
			network.set(true);
			yield* Effect.promise(() => waitFor(() => expect(view.writes).toHaveLength(1)));
			expect(view.writes[0].change).toMatchObject({
				kind: "entry",
				itemId: "alpha",
				answers: { note: "Offline note" },
			});
			yield* Effect.promise(() => waitFor(() => expect(draftKeys()).toEqual([])));
			expect(screen.queryByText(/Alpha will be sent/)).toBeNull();
		}),
	testTimeout,
);

it.live(
	"shows both versions of a correction that lost to another device and saves the person's choice over the latest",
	() =>
		Effect.gen(function* () {
			yield* forgetDrafts;
			const view = mountRecords(
				(input, attempt) =>
					attempt === 1
						? stale()
						: Effect.succeed({ revision: 5, change: null, id: input.change.id }),
				undefined,
				[],
				{ latest: [theirs] },
			);
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			const form = yield* editFirst("My note");
			const latest = yield* Effect.promise(() =>
				within(form).findByRole("region", { name: "Latest" }),
			);
			expect(within(latest).getByText("Their note")).toBeTruthy();
			expect(
				within(within(form).getByRole("region", { name: "Yours" })).getByText("My note"),
			).toBeTruthy();
			fireEvent.click(within(form).getByRole("button", { name: "Keep yours" }));
			yield* Effect.promise(() => waitFor(() => expect(view.writes).toHaveLength(2)));
			const [lost, kept] = view.writes;
			expect(lost.change).toMatchObject({ revision: 3, answers: { note: "My note" } });
			expect(kept.change).toMatchObject({
				id: "e1",
				revision: 4,
				answers: { again: true, note: "My note" },
			});
			expect(kept.idempotencyKey).not.toBe(lost.idempotencyKey);
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByRole("dialog", { name: "Session" })).toBeNull()),
			);
			expect(draftKeys()).toEqual([]);
		}),
	testTimeout,
);

it.live(
	"keeps the latest version of a competing correction without sending the person's",
	() =>
		Effect.gen(function* () {
			yield* forgetDrafts;
			const view = mountRecords(stale, undefined, [], { latest: [theirs] });
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			const form = yield* editFirst("My note");
			yield* Effect.promise(() => within(form).findByRole("region", { name: "Latest" }));
			fireEvent.click(within(form).getByRole("button", { name: "Keep latest" }));
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByRole("dialog", { name: "Session" })).toBeNull()),
			);
			expect(view.writes).toHaveLength(1);
			yield* Effect.promise(() => waitFor(() => expect(draftKeys()).toEqual([])));
		}),
	testTimeout,
);

it.live(
	"asks which version to keep when an offline correction meets a newer one on reconnect",
	() =>
		Effect.gen(function* () {
			yield* forgetDrafts;
			const network = testConnection(false);
			const view = mountRecords(stale, undefined, [], { latest: [theirs], connection: network });
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			yield* editFirst("My note");
			yield* noticeFor("An entry for Alpha will be sent when you're back online.");
			network.set(true);
			const notice = yield* noticeFor(
				"An entry for Alpha changed somewhere else before your changes were saved.",
			);
			expect(view.writes).toHaveLength(1);
			fireEvent.click(within(notice).getByRole("button", { name: "Resume" }));
			const form = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
			yield* Effect.promise(() => within(form).findByRole("region", { name: "Latest" }));
			expect(
				within(within(form).getByRole("region", { name: "Yours" })).getByText("My note"),
			).toBeTruthy();
		}),
	testTimeout,
);

it.live(
	"deletes an accidental entry only after confirmation",
	() =>
		Effect.gen(function* () {
			yield* forgetDrafts;
			const view = mountRecords();
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			fireEvent.click(yield* Effect.promise(() => screen.findByRole("radio", { name: "History" })));
			const [edit] = yield* Effect.promise(() =>
				screen.findAllByRole("button", { name: /^Edit Alpha/ }),
			);
			fireEvent.click(edit);
			const form = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
			fireEvent.click(within(form).getByRole("button", { name: "Delete" }));
			const confirm = yield* Effect.promise(() =>
				screen.findByRole("alertdialog", { name: "Delete this entry?" }),
			);
			fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull()),
			);
			expect(view.writes).toEqual([]);
			fireEvent.click(within(form).getByRole("button", { name: "Delete" }));
			fireEvent.click(
				within(
					yield* Effect.promise(() =>
						screen.findByRole("alertdialog", { name: "Delete this entry?" }),
					),
				).getByRole("button", { name: "Delete" }),
			);
			yield* Effect.promise(() => waitFor(() => expect(view.writes).toHaveLength(1)));
			expect(view.writes[0]).toMatchObject({
				expectedRevision: 7,
				trackerId: "tracker-1",
				change: { id: "e1", revision: 3, kind: "delete-entry" },
			});
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByRole("dialog", { name: "Session" })).toBeNull()),
			);
		}),
	testTimeout,
);

const mountFocused = (focus: TrackerFocus) =>
	Effect.acquireRelease(
		Effect.sync(() => mountRecords(undefined, focus)),
		(view) => Effect.promise(view.dispose),
	);

it.live(
	"opens a linked entry for editing",
	() =>
		Effect.gen(function* () {
			const view = yield* mountFocused({ id: "e0", kind: "entry" });
			const form = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
			expect(within(form).getByRole("textbox", { name: "Note" })).toHaveProperty(
				"value",
				"First note",
			);
			expect(view.reads).toContainEqual({ focusEntry: "e0", trackerId: "tracker-1" });
			expect(view.focused).toEqual(["entry"]);
		}),
	testTimeout,
);

it.live(
	"opens a linked item's history",
	() =>
		Effect.gen(function* () {
			const view = yield* mountFocused({ id: "beta", kind: "item" });
			yield* Effect.promise(() => screen.findByRole("dialog", { name: "Beta" }));
			expect(view.reads).toContainEqual({ itemId: "beta", trackerId: "tracker-1" });
			expect(view.focused).toEqual(["item"]);
		}),
	testTimeout,
);

it.live(
	"opens the log form from a link",
	() =>
		Effect.gen(function* () {
			const view = yield* mountFocused({ kind: "log" });
			const form = yield* Effect.promise(() => screen.findByRole("dialog", { name: "Session" }));
			expect(within(form).getByRole("searchbox", { name: "Subject" })).toBeTruthy();
			expect(view.focused).toEqual(["log"]);
		}),
	testTimeout,
);

it.live(
	"explains a link to a record that is gone",
	() =>
		Effect.gen(function* () {
			const view = yield* mountFocused({ id: "missing", kind: "entry" });
			yield* Effect.promise(() => screen.findByText("This is no longer available."));
			expect(screen.queryByRole("dialog")).toBeNull();
			expect(view.focused).toEqual(["entry"]);
		}),
	testTimeout,
);
