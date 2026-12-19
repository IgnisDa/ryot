import { expect } from "bun:test";

import type { ContractRequest } from "@ryot-io/contract/client";
import { ApplicationConflict } from "@ryot-io/contract/modules/applications/schemas";
import type {
	TrackerDefinition,
	TrackerProposal,
} from "@ryot-io/contract/modules/applications/trackers";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";

import { TrackerEditor } from "./editor";

type Proposal = typeof TrackerProposal.Type;
type Preview = ContractRequest<"applications", "previewTracker">["payload"];

const saved: TrackerDefinition = {
	revision: 4,
	retired: false,
	id: "tracker-1",
	name: "Journal",
	entryName: "Note",
	hintFieldId: null,
	itemName: "Subject",
	itemTypeId: "type-1",
	fields: [
		{
			name: "Mood",
			id: "field-1",
			maximum: null,
			kind: "choice",
			retired: false,
			options: [{ name: "Calm", id: "option-1", retired: false }],
		},
	],
};

const placementOf = (preview: Preview): Proposal["placement"] => {
	if (preview.expectedRevision === 0) {
		return "add";
	}
	return preview.retired ? "remove" : "unchanged";
};

const wideEdge = { compact: false, intent: "none", owner: "kernel" } as const;

const mountEditor = (
	options: {
		readonly latest?: null | TrackerDefinition;
		readonly catalog?: readonly TrackerDefinition[];
		readonly apply?: (attempt: number) => Effect.Effect<void, AuthenticatedApiError>;
	} = {},
) => {
	const previews: Preview[] = [];
	const applied: Proposal[] = [];
	const savedIds: string[] = [];
	let refreshes = 0;
	const catalog = options.catalog ?? [];
	const view = mountHostedTestScreen(
		<EdgeContext.Provider value={wideEdge}>
			<TrackerEditor
				readOnly={false}
				catalog={catalog}
				onCancel={() => undefined}
				latest={options.latest ?? null}
				onSaved={(id) => savedIds.push(id)}
				onRefresh={() => {
					refreshes += 1;
				}}
			/>
		</EdgeContext.Provider>,
		{
			query: () => Effect.succeed({ data: {} }),
			layer: makeApplicationsApi({
				applyTracker: (_scope, request) =>
					Effect.suspend(() => {
						applied.push(request.payload);
						return options.apply?.(applied.length) ?? Effect.void;
					}).pipe(Effect.as({ revision: 1, change: null, id: request.payload.edit.design.id })),
				previewTracker: (_scope, request) =>
					Effect.sync(() => {
						previews.push(request.payload);
						return {
							edit: request.payload,
							expectedApplicationRevision: 9,
							placement: placementOf(request.payload),
							submittedAt: "2026-12-13T10:00:00.000Z",
							idempotencyKey: `key-${previews.length}`,
							fingerprint: `fingerprint-${previews.length}`,
							sharedWith: catalog.flatMap(({ id, name, itemTypeId }) =>
								id !== request.payload.design.id && itemTypeId === request.payload.design.itemTypeId
									? [name]
									: [],
							),
						};
					}),
			}),
		},
	);
	return { view, applied, previews, savedIds, refreshes: () => refreshes };
};

const typeInto = (label: string, value: string, index = 0) =>
	fireEvent.change(screen.getAllByLabelText(label)[index], { target: { value } });

const chooseOption = (combobox: RegExp, option: string) => {
	fireEvent.click(screen.getByRole("combobox", { name: combobox }));
	const choice = screen.getByRole("option", { name: option });
	fireEvent.pointerDown(choice, { pointerType: "mouse" });
	fireEvent.click(choice);
};

it.live("creates a tracker with a choice field and a previous-answer hint", () =>
	Effect.gen(function* () {
		const editor = mountEditor();
		yield* Effect.addFinalizer(() => Effect.promise(editor.view.dispose));
		yield* Effect.promise(() => screen.findByRole("button", { name: /^Review/ }));
		expect(screen.queryByText("Design access")).toBeNull();
		expect(screen.queryByRole("button", { name: "Customize form" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Review tracker" }));
		expect(screen.getAllByText("Enter a name.")).toHaveLength(3);
		expect(editor.previews).toEqual([]);
		typeInto("Name", " Journal ");
		typeInto("Item name", "Subject");
		typeInto("Entry name", "Note");
		fireEvent.click(screen.getByRole("button", { name: "Add field" }));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("menuitem", { name: "One choice" })),
		);
		typeInto("Field name", "Mood");
		fireEvent.click(screen.getByRole("button", { name: "Review tracker" }));
		expect(screen.getByText("Add at least one choice.")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Add choice" }));
		yield* Effect.promise(() =>
			waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Choice 1"))),
		);
		typeInto("Choice 1", "Calm");
		chooseOption(/^Show previous answer/, "Mood");
		fireEvent.click(screen.getByRole("button", { name: "Review tracker" }));
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Review new tracker" }));
		expect(editor.previews).toHaveLength(1);
		const [preview] = editor.previews;
		const [mood] = preview.design.fields;
		expect(preview).toMatchObject({ retired: false, expectedRevision: 0 });
		expect(preview.design).toMatchObject({
			name: "Journal",
			entryName: "Note",
			itemName: "Subject",
			hintFieldId: mood.id,
		});
		expect(preview.design.id).not.toBe(preview.design.itemTypeId);
		expect(mood).toMatchObject({ name: "Mood", kind: "choice", options: [{ name: "Calm" }] });
		expect(screen.getByText("Create “Journal”")).toBeTruthy();
		expect(screen.getByText("Adds it to Home, navigation and search.")).toBeTruthy();
		expect(screen.queryByText(/^Shares its items/)).toBeNull();
		expect(screen.getByText("One of Calm")).toBeTruthy();
		expect(screen.getByText("Shows previous answer")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Back to editing" }));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Review tracker" })),
		);
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Review new tracker" }));
		expect(editor.previews[1].design).toEqual(preview.design);
		fireEvent.click(screen.getByRole("button", { name: "Create tracker" }));
		yield* Effect.promise(() =>
			waitFor(() => expect(editor.savedIds).toEqual([preview.design.id])),
		);
		expect(editor.applied).toHaveLength(1);
		expect(editor.applied[0].fingerprint).toBe("fingerprint-2");
	}),
);

it.live("reuses another tracker's items", () =>
	Effect.gen(function* () {
		const editor = mountEditor({ catalog: [saved] });
		yield* Effect.addFinalizer(() => Effect.promise(editor.view.dispose));
		yield* Effect.promise(() => screen.findByRole("button", { name: /^Review/ }));
		typeInto("Name", "Second");
		fireEvent.click(screen.getByRole("radio", { name: "Items from another tracker" }));
		expect(screen.getByLabelText<HTMLInputElement>("Item name").value).toBe("Subject");
		typeInto("Entry name", "Mention");
		fireEvent.click(screen.getByRole("button", { name: "Review tracker" }));
		yield* Effect.promise(() => screen.findByText("Shares its items with Journal."));
		expect(editor.previews[0].design).toMatchObject({ itemName: "Subject", itemTypeId: "type-1" });
	}),
);

it.live("keeps saved field types and archives instead of deleting", () =>
	Effect.gen(function* () {
		const editor = mountEditor({
			latest: saved,
			catalog: [saved, { ...saved, name: "Second", id: "tracker-2" }],
		});
		yield* Effect.addFinalizer(() => Effect.promise(editor.view.dispose));
		yield* Effect.promise(() => screen.findByRole("button", { name: /^Review/ }));
		expect(screen.getByText("Design access")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Customize form" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Review changes" }).hasAttribute("disabled")).toBe(
			true,
		);
		expect(
			screen.getByRole("combobox", { name: /^Type/ }).hasAttribute("disabled") ||
				screen.getByRole("combobox", { name: /^Type/ }).getAttribute("aria-disabled") === "true",
		).toBe(true);
		fireEvent.click(screen.getByRole("button", { name: "Archive Calm" }));
		fireEvent.click(screen.getByRole("button", { name: "Archive field" }));
		expect(screen.getByRole("heading", { name: "Archived fields" })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Review changes" }));
		const changes = within(screen.getByRole("region", { name: "Changes" }));
		expect(changes.getByText("Archive field “Mood”. Its answers are kept.")).toBeTruthy();
		expect(
			changes.getByText("Archive choice “Calm” in “Mood”. Entries that used it keep it."),
		).toBeTruthy();
		expect(changes.queryByText(/Home, navigation and search/)).toBeNull();
		expect(changes.getByText("Shares its items with Second.")).toBeTruthy();
		expect(editor.previews[0]).toMatchObject({ retired: false, expectedRevision: 4 });
		expect(editor.previews[0].design.fields).toMatchObject([
			{ id: "field-1", retired: true, options: [{ retired: true, id: "option-1" }] },
		]);
	}),
);

it.live("archives a tracker after review and recovers from a conflicting change", () =>
	Effect.gen(function* () {
		const editor = mountEditor({
			latest: saved,
			catalog: [saved],
			apply: (attempt) =>
				attempt === 1
					? Effect.fail(
							new AuthenticatedApiError({
								cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
							}),
						)
					: Effect.void,
		});
		yield* Effect.addFinalizer(() => Effect.promise(editor.view.dispose));
		yield* Effect.promise(() => screen.findByRole("button", { name: /^Review/ }));
		fireEvent.click(screen.getByRole("button", { name: "Archive" }));
		yield* Effect.promise(() => screen.findByRole("button", { name: "Archive tracker" }));
		expect(editor.previews[0]).toMatchObject({ retired: true, expectedRevision: 4 });
		const changes = within(screen.getByRole("region", { name: "Changes" }));
		expect(
			changes.getByText("Archive this tracker. Its entries stay in your history."),
		).toBeTruthy();
		expect(changes.getByText("Removes it from Home, navigation and search.")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Archive tracker" }));
		yield* Effect.promise(() => screen.findByText("Your trackers changed on another device."));
		expect(editor.refreshes()).toBe(1);
		expect(editor.savedIds).toEqual([]);
		fireEvent.click(screen.getByRole("button", { name: "Keep my changes" }));
		yield* Effect.promise(() => waitFor(() => expect(editor.previews).toHaveLength(2)));
		expect(editor.previews[1]).toMatchObject({ retired: true });
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Archive tracker" })),
		);
		yield* Effect.promise(() => waitFor(() => expect(editor.savedIds).toEqual(["tracker-1"])));
		expect(editor.applied.map(({ fingerprint }) => fingerprint)).toEqual([
			"fingerprint-1",
			"fingerprint-2",
		]);
	}),
);

it.live("sets up a map and a filter and explains how location and photos stay private", () =>
	Effect.gen(function* () {
		const editor = mountEditor();
		yield* Effect.addFinalizer(() => Effect.promise(editor.view.dispose));
		yield* Effect.promise(() => screen.findByRole("button", { name: /^Review/ }));
		typeInto("Name", "Journal");
		typeInto("Item name", "Subject");
		typeInto("Entry name", "Note");
		const addField = (kind: string, name: string, index: number) =>
			Effect.gen(function* () {
				fireEvent.click(screen.getByRole("button", { name: "Add field" }));
				fireEvent.click(yield* Effect.promise(() => screen.findByRole("menuitem", { name: kind })));
				typeInto("Field name", name, index);
			});
		yield* addField("Location", "Where", 0);
		expect(screen.getByText("Optional. It's never looked up with another service.")).toBeTruthy();
		expect(screen.getByRole("switch", { name: /^Map/ })).toBeTruthy();
		expect(screen.queryByRole("combobox", { name: /^Filter/ })).toBeNull();
		yield* addField("Photos", "Pictures", 1);
		expect(
			screen.getByText("Photos stay private unless you include them on a shared page."),
		).toBeTruthy();
		yield* addField("Yes or no", "Again", 2);
		fireEvent.click(screen.getByRole("switch", { name: /^Map/ }));
		chooseOption(/^Filter/, "Again");
		fireEvent.click(screen.getByRole("button", { name: "Review tracker" }));
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Review new tracker" }));
		const [preview] = editor.previews;
		const again = preview.design.fields.find(({ name }) => name === "Again");
		expect(preview.design).toMatchObject({ map: true, revisitFieldId: again?.id });
		expect(preview.design.fields.map(({ kind }) => kind)).toEqual([
			"location",
			"photos",
			"boolean",
		]);
		const form = within(screen.getByRole("region", { name: "What you'll fill in" }));
		expect(form.getByText("Filter by “Again”")).toBeTruthy();
		expect(form.getByText("Map")).toBeTruthy();
		expect(form.getByText("Optional. It's never looked up with another service.")).toBeTruthy();
		expect(
			form.getByText("Photos stay private unless you include them on a shared page."),
		).toBeTruthy();
	}),
);
