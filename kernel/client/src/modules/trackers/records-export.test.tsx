import { expect } from "bun:test";

import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { assert } from "@ryot-io/testing/assert";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, Schema } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { type FileDownloadRequest, FileDownloads } from "#/modules/downloads/file";

import { RecordsExport } from "./records-export";
import { RecordsDocument } from "./records-export-service";
import type { TrackerPageData, TrackerPageInput } from "./records-service";

const definition: TrackerDefinition = {
	revision: 4,
	retired: true,
	id: "tracker-1",
	name: "Tastings",
	itemName: "Wine",
	hintFieldId: null,
	entryName: "Tasting",
	itemTypeId: "type-1",
	fields: [
		{
			id: "style",
			name: "Style",
			maximum: null,
			kind: "choice",
			retired: false,
			options: [{ id: "red", name: "Red", retired: false }],
		},
		{ id: "shots", options: [], maximum: null, name: "Photos", kind: "photos", retired: false },
	],
};

const firstPage: TrackerPageData = {
	definition,
	previous: null,
	nextItems: null,
	nextEntries: 40,
	items: [{ id: "alpha", revision: 1, name: "Alpha", itemTypeId: "type-1" }],
	entries: [
		{
			id: "e2",
			revision: 1,
			itemId: "alpha",
			itemName: "Alpha",
			trackerId: "tracker-1",
			localDate: "2026-02-01",
			occurredAt: "2026-02-01T10:00:00.000Z",
			answers: { style: "red", shots: { ids: ["p1"], kind: "photos" } },
		},
	],
};

const secondPage: TrackerPageData = {
	...firstPage,
	items: [],
	nextEntries: null,
	entries: [
		{
			id: "e1",
			revision: 2,
			answers: {},
			itemId: "alpha",
			itemName: "Alpha",
			trackerId: "tracker-1",
			occurredAt: "2026-01-01T08:00:00.000Z",
		},
	],
};

const mountExport = (
	respond: (query: TrackerPageInput, call: number) => null | TrackerPageData,
) => {
	const reads: TrackerPageInput[] = [];
	const downloads: FileDownloadRequest[] = [];
	const view = mountHostedTestScreen(<RecordsExport compact={false} definition={definition} />, {
		query: () => Effect.succeed({ data: {} }),
		layer: Layer.mergeAll(
			makeAuthenticatedApiStub({
				applications: {
					trackerPage: (_scope, request) =>
						Effect.suspend(() => {
							reads.push(request.query);
							const page = respond(request.query, reads.length);
							return page === null
								? Effect.fail(new AuthenticatedApiError({ cause: "Connection lost" }))
								: Effect.succeed(page);
						}),
				},
			}),
			Layer.succeed(FileDownloads, {
				download: (request) => Effect.sync(() => void downloads.push(request)),
			}),
		),
	});
	return { ...view, reads, downloads };
};

const pageAt = (query: TrackerPageInput) => (query.offset === 40 ? secondPage : firstPage);

const openDialog = Effect.fn(function* () {
	fireEvent.click(
		yield* Effect.promise(() => screen.findByRole("button", { name: "Export entries" })),
	);
	const dialog = yield* Effect.promise(() =>
		screen.findByRole("dialog", { name: "Export entries" }),
	);
	expect(dialog.textContent).toContain("download a full backup");
	return dialog;
});

it.live("downloads every page of a retired tracker's records as one JSON file", () =>
	Effect.gen(function* () {
		const view = mountExport(pageAt);
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const dialog = yield* openDialog();
		fireEvent.click(within(dialog).getByRole("button", { name: "Download" }));
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()));
		expect(view.reads).toEqual([
			{ trackerId: "tracker-1" },
			{ offset: 40, trackerId: "tracker-1" },
		]);
		expect(view.downloads).toHaveLength(1);
		const [request] = view.downloads;
		expect(request.fileName).toBe("Tastings entries.json");
		assert("source" in request);
		const { exportedAt, ...document } = yield* Schema.decodeEffect(RecordsDocument)(
			yield* Effect.promise(() => request.source.text()),
		);
		expect(exportedAt).not.toBe("");
		expect(document).toEqual({
			fields: definition.fields,
			items: [{ id: "alpha", name: "Alpha" }],
			tracker: {
				retired: true,
				id: "tracker-1",
				name: "Tastings",
				itemName: "Wine",
				entryName: "Tasting",
			},
			entries: [
				{
					id: "e2",
					itemId: "alpha",
					localDate: "2026-02-01",
					occurredAt: "2026-02-01T10:00:00.000Z",
					answers: { style: "red", shots: { ids: ["p1"], kind: "photos" } },
				},
				{ id: "e1", answers: {}, itemId: "alpha", occurredAt: "2026-01-01T08:00:00.000Z" },
			],
		});
	}),
);

it.live("downloads nothing when a page fails and succeeds on try again", () =>
	Effect.gen(function* () {
		const view = mountExport((query, call) => (call === 2 ? null : pageAt(query)));
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const dialog = yield* openDialog();
		fireEvent.click(within(dialog).getByRole("button", { name: "Download" }));
		yield* Effect.promise(() => within(dialog).findByText("Couldn't export entries. Try again."));
		expect(view.downloads).toEqual([]);
		fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()));
		expect(view.downloads).toHaveLength(1);
	}),
);

it.live("downloads nothing when entries shift between pages", () =>
	Effect.gen(function* () {
		const view = mountExport((query) =>
			query.offset === 40 ? { ...secondPage, entries: firstPage.entries } : firstPage,
		);
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const dialog = yield* openDialog();
		fireEvent.click(within(dialog).getByRole("button", { name: "Download" }));
		yield* Effect.promise(() =>
			within(dialog).findByText("Entries changed during the export. Try again."),
		);
		expect(view.downloads).toEqual([]);
	}),
);
