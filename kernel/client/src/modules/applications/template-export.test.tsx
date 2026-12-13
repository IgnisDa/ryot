import { expect } from "bun:test";

import { TrackerTemplate } from "@ryot-io/contract/modules/applications/templates";
import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, Schema } from "effect";

import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { FileDownloadError, FileDownloads } from "#/modules/downloads/file";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";

import { ShareTracker } from "./template-export";

const edge = { compact: false, intent: "none", owner: "kernel" } as const;

const tracker = (overrides: Pick<TrackerDefinition, "id" | "name" | "retired">) => ({
	fields: [],
	revision: 1,
	hintFieldId: null,
	itemName: "Place",
	entryName: "Visit",
	itemTypeId: "place",
	...overrides,
});

const visits = tracker({ id: "visits", name: "Visits", retired: false });
const reading = tracker({ id: "reading", retired: false, name: "Reading" });
const old = tracker({ id: "old", name: "Old", retired: true });

const template: TrackerTemplate = {
	example: null,
	source: "visits",
	dependencies: [],
	permissions: { report: false },
	design: {
		map: true,
		name: "Visits",
		itemName: "Place",
		entryName: "Visit",
		hintFieldId: "dish",
		revisitFieldId: "again",
		fields: [
			{ id: "dish", options: [], name: "Dish", kind: "text", maximum: null, retired: false },
			{
				id: "mood",
				name: "Mood",
				maximum: null,
				kind: "choice",
				retired: false,
				options: [
					{ id: "calm", name: "Calm", retired: false },
					{ id: "busy", name: "Busy", retired: false },
				],
			},
			{ id: "again", options: [], name: "Again", maximum: null, retired: false, kind: "boolean" },
			{ id: "spot", options: [], name: "Spot", maximum: null, retired: false, kind: "location" },
		],
	},
};

const mount = (
	options: {
		readonly trackers?: readonly TrackerDefinition[];
		readonly download?: () => Effect.Effect<void, FileDownloadError>;
	} = {},
) => {
	const requested: string[] = [];
	const files: { readonly name: string; readonly source: Blob }[] = [];
	const layer = Layer.merge(
		makeApplicationsApi({
			trackers: () => Effect.succeed(options.trackers ?? [visits, reading, old]),
			exportTemplate: (_scope, request) =>
				Effect.sync(() => {
					requested.push(request.query.trackerId);
					return { ...template, source: request.query.trackerId };
				}),
		}),
		Layer.succeed(FileDownloads, {
			download: (request) =>
				Effect.suspend(() => {
					if ("source" in request) {
						files.push({ name: request.fileName, source: request.source });
					}
					return options.download?.() ?? Effect.void;
				}),
		}),
	);
	const view = mountHostedTestScreen(
		<EdgeContext.Provider value={edge}>
			<ShareTracker />
		</EdgeContext.Provider>,
		{ layer, query: () => Effect.succeed({ data: {} }) },
	);
	return Effect.acquireRelease(Effect.succeed({ files, requested }), () =>
		Effect.promise(view.dispose),
	);
};

const open = Effect.gen(function* () {
	fireEvent.click(
		yield* Effect.promise(() => screen.findByRole("button", { name: "Share tracker" })),
	);
	return within(
		yield* Effect.promise(() => screen.findByRole("dialog", { name: "Share tracker" })),
	);
});

const decodeTemplate = Schema.decodeUnknownEffect(Schema.fromJsonString(TrackerTemplate));

const downloaded = (files: readonly { readonly source: Blob }[]) =>
	Effect.gen(function* () {
		yield* Effect.promise(() => waitFor(() => expect(files).toHaveLength(1)));
		const source = files[0]?.source ?? new Blob();
		return yield* decodeTemplate(yield* Effect.promise(() => source.text()));
	});

it.live("previews the exact design and downloads it without an example or report", () =>
	Effect.gen(function* () {
		const { files, requested } = yield* mount();
		const dialog = yield* open;
		expect(yield* Effect.promise(() => dialog.findByText("One of Calm or Busy"))).toBeTruthy();
		expect(dialog.getByText("Dish")).toBeTruthy();
		expect(dialog.getByText("Shows previous answer")).toBeTruthy();
		expect(dialog.getByText("Filter by “Again”")).toBeTruthy();
		expect(dialog.getByText("Map")).toBeTruthy();
		expect(
			dialog.getByText(
				"People who get the file see the names of this tracker, its fields and its choices.",
			),
		).toBeTruthy();
		expect(
			dialog.getByRole("switch", { name: "Include an example" }).getAttribute("aria-checked"),
		).toBe("false");
		expect(
			dialog.getByRole("switch", { name: "Suggest a report" }).getAttribute("aria-checked"),
		).toBe("false");
		fireEvent.click(dialog.getByRole("button", { name: "Download" }));
		expect(yield* downloaded(files)).toEqual(template);
		expect(files[0]?.name).toBe("Visits.json");
		expect(requested).toEqual(["visits"]);
		expect(
			yield* Effect.promise(() =>
				dialog.findByText("Downloaded. Send the file to anyone who wants this tracker."),
			),
		).toBeTruthy();
	}),
);

it.live("offers only active trackers and adds an explicit example and report", () =>
	Effect.gen(function* () {
		const { files, requested } = yield* mount();
		const dialog = yield* open;
		fireEvent.click(dialog.getByRole("combobox", { name: /^Tracker/ }));
		expect(screen.queryByRole("option", { name: "Old" })).toBeNull();
		const option = yield* Effect.promise(() => screen.findByRole("option", { name: "Reading" }));
		fireEvent.pointerDown(option, { pointerType: "mouse" });
		fireEvent.click(option);
		yield* Effect.promise(() => waitFor(() => expect(requested).toEqual(["visits", "reading"])));
		fireEvent.click(dialog.getByRole("switch", { name: "Include an example" }));
		fireEvent.change(dialog.getByRole("textbox", { name: /^Example/ }), {
			target: { value: "  Corner café, tried the soup  " },
		});
		fireEvent.click(dialog.getByRole("switch", { name: "Suggest a report" }));
		yield* Effect.promise(() => dialog.findByText("One of Calm or Busy"));
		fireEvent.click(dialog.getByRole("button", { name: "Download" }));
		expect(yield* downloaded(files)).toEqual({
			...template,
			source: "reading",
			permissions: { report: true },
			example: "Corner café, tried the soup",
		});
	}),
);

it.live("reports a failed download", () =>
	Effect.gen(function* () {
		yield* mount({ download: () => Effect.fail(new FileDownloadError({ cause: "denied" })) });
		const dialog = yield* open;
		yield* Effect.promise(() => dialog.findByText("One of Calm or Busy"));
		fireEvent.click(dialog.getByRole("button", { name: "Download" }));
		expect(
			yield* Effect.promise(() => dialog.findByText("Couldn't download this file. Try again.")),
		).toBeTruthy();
	}),
);
