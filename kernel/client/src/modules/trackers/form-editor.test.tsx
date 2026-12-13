import { expect } from "bun:test";

import type { ContractRequest } from "@ryot-io/contract/client";
import {
	ApplicationConflict,
	type FormPreset,
} from "@ryot-io/contract/modules/applications/schemas";
import type { TrackerField } from "@ryot-io/contract/modules/applications/trackers";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";

import { CustomizeFormButton } from "./form-editor";

type Edit = ContractRequest<"applications", "editForms">["payload"];

const venue: TrackerField = {
	options: [],
	kind: "text",
	maximum: null,
	name: "Venue",
	retired: false,
	id: "field-venue",
};
const company: TrackerField = {
	maximum: null,
	kind: "choice",
	retired: false,
	name: "Company",
	id: "field-company",
	options: [
		{ name: "Alone", retired: false, id: "option-alone" },
		{ retired: false, name: "Friends", id: "option-friends" },
	],
};
const rating: TrackerField = {
	...venue,
	maximum: 5,
	kind: "rating",
	name: "Rating",
	id: "field-rating",
};
const mood: TrackerField = { ...venue, name: "Mood", retired: true, id: "field-mood" };
const fields = [company, venue, rating, mood];

const blank = { when: null, hidden: false, initial: null, required: false };
const wideEdge = { compact: false, intent: "none", owner: "kernel" } as const;

const mountForms = (
	options: {
		readonly saved?: readonly FormPreset[];
		readonly fields?: readonly TrackerField[];
		readonly edit?: (attempt: number) => Effect.Effect<void, AuthenticatedApiError>;
	} = {},
) => {
	let revision = 7;
	const edits: Edit[] = [];
	const view = mountHostedTestScreen(
		<EdgeContext.Provider value={wideEdge}>
			<CustomizeFormButton
				formKey="movies"
				readOnly={false}
				scope="scope-watch"
				fields={options.fields ?? fields}
			/>
		</EdgeContext.Provider>,
		{
			query: () => Effect.succeed({ data: {} }),
			layer: makeApplicationsApi({
				editForms: (_scope, request) =>
					Effect.suspend(() => {
						edits.push(request.payload);
						return options.edit?.(edits.length) ?? Effect.void;
					}).pipe(
						Effect.tapError(() =>
							Effect.sync(() => {
								revision += 1;
							}),
						),
						Effect.map(() => ({
							revision,
							home: [],
							canUndo: false,
							applicationId: "application-1",
						})),
					),
				arrangement: () =>
					Effect.sync(() => ({
						revision,
						active: [],
						catalog: [],
						canUndo: false,
						selection: null,
						applicationId: "application-1",
						forms: [
							{ key: "movies", scope: "scope-watch", presets: options.saved ?? [] },
							{
								key: "movies",
								scope: "scope-movie",
								presets: [{ name: "", rules: [], id: "default" }],
							},
						],
					})),
			}),
		},
	);
	return { view, edits };
};

const openEditor = () =>
	Effect.gen(function* () {
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Customize form" })),
		);
		return within(
			yield* Effect.promise(() => screen.findByRole("dialog", { name: "Customize form" })),
		);
	});

const chooseOption = (combobox: RegExp, option: RegExp) => {
	fireEvent.click(screen.getByRole("combobox", { name: combobox }));
	const choice = screen.getByRole("option", { name: option });
	fireEvent.pointerDown(choice, { pointerType: "mouse" });
	fireEvent.click(choice);
};

const toggle = (name: string) => fireEvent.click(screen.getByRole("switch", { name }));

it.live("changes the everyday form while keeping every question available", () =>
	Effect.gen(function* () {
		const forms = mountForms();
		yield* Effect.addFinalizer(() => Effect.promise(forms.view.dispose));
		const dialog = yield* openEditor();
		expect(
			dialog.getByText(
				"Applies only when you log here. The full form with every question stays available.",
			),
		).toBeTruthy();
		expect(dialog.queryByText("Mood")).toBeNull();
		fireEvent.click(dialog.getByRole("button", { name: "Edit Venue" }));
		yield* Effect.promise(() => dialog.findByRole("heading", { name: "Venue" }));
		toggle("Required");
		fireEvent.change(dialog.getByLabelText("Default answer"), { target: { value: " Cinema " } });
		fireEvent.click(dialog.getByRole("button", { name: "All questions" }));
		yield* Effect.promise(() =>
			waitFor(() =>
				expect(document.activeElement).toBe(dialog.getByRole("button", { name: "Edit Venue" })),
			),
		);
		expect(dialog.getByText("Required, Prefilled")).toBeTruthy();
		fireEvent.click(dialog.getByRole("button", { name: "Edit Rating" }));
		toggle("Show this question");
		fireEvent.click(dialog.getByRole("button", { name: "All questions" }));
		fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()));
		expect(forms.edits).toHaveLength(1);
		const [edit] = forms.edits;
		expect(edit).toMatchObject({ key: "movies", expectedRevision: 7, scope: "scope-watch" });
		expect(edit.presets).toEqual([
			{
				name: "",
				id: "default",
				rules: [
					{ ...blank, fieldId: "field-company" },
					{ ...blank, required: true, initial: "Cinema", fieldId: "field-venue" },
					{ ...blank, hidden: true, fieldId: "field-rating" },
				],
			},
		]);
	}),
);

it.live("creates a named shortcut that asks a question only after a matching answer", () =>
	Effect.gen(function* () {
		const forms = mountForms();
		yield* Effect.addFinalizer(() => Effect.promise(forms.view.dispose));
		const dialog = yield* openEditor();
		fireEvent.click(dialog.getByRole("button", { name: "New shortcut" }));
		const name = dialog.getByLabelText("Shortcut name");
		yield* Effect.promise(() => waitFor(() => expect(document.activeElement).toBe(name)));
		expect(
			dialog.getByText(
				"A separate shortcut that asks only the questions you keep shown. The everyday form stays as it is.",
			),
		).toBeTruthy();
		fireEvent.click(dialog.getByRole("button", { name: "Edit Company" }));
		expect(
			dialog.getByText(
				"Move a shown yes or no or single-choice question above this one to use it here.",
			),
		).toBeTruthy();
		fireEvent.click(dialog.getByRole("button", { name: "All questions" }));
		fireEvent.click(dialog.getByRole("button", { name: "Edit Venue" }));
		chooseOption(/^Ask only when/, /^Company/);
		chooseOption(/^Answer is/, /^Friends/);
		fireEvent.click(dialog.getByRole("button", { name: "All questions" }));
		fireEvent.click(dialog.getByRole("button", { name: "Edit Company" }));
		toggle("Show this question");
		fireEvent.click(dialog.getByRole("button", { name: "All questions" }));
		fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
		expect(dialog.getByText("Enter a name.")).toBeTruthy();
		expect(dialog.getByText("Needs attention, Conditional")).toBeTruthy();
		expect(forms.edits).toEqual([]);
		fireEvent.change(dialog.getByLabelText("Shortcut name"), { target: { value: " Date night " } });
		fireEvent.click(dialog.getByRole("button", { name: "Edit Company" }));
		toggle("Show this question");
		fireEvent.click(dialog.getByRole("button", { name: "All questions" }));
		fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
		yield* Effect.promise(() => waitFor(() => expect(forms.edits).toHaveLength(1)));
		const [{ presets }] = forms.edits;
		expect(presets).toHaveLength(1);
		expect(presets[0]).toMatchObject({ name: "Date night" });
		expect(presets[0].id).not.toBe("default");
		expect(presets[0].rules).toEqual([
			{ ...blank, fieldId: "field-company" },
			{
				...blank,
				fieldId: "field-venue",
				when: { value: "option-friends", fieldId: "field-company" },
			},
			{ ...blank, fieldId: "field-rating" },
		]);
	}),
);

it.live("removes a shortcut and adds new questions to the saved forms", () =>
	Effect.gen(function* () {
		const forms = mountForms({
			saved: [
				{
					name: "",
					id: "default",
					rules: [
						{ ...blank, fieldId: "field-venue" },
						{ ...blank, hidden: true, fieldId: "field-mood" },
					],
				},
				{ name: "Quick", id: "shortcut-1", rules: [{ ...blank, fieldId: "field-rating" }] },
				{ rules: [], name: "Later", id: "shortcut-2" },
			],
		});
		yield* Effect.addFinalizer(() => Effect.promise(forms.view.dispose));
		const dialog = yield* openEditor();
		chooseOption(/^Form/, /^Quick/);
		fireEvent.change(dialog.getByLabelText("Shortcut name"), { target: { value: "later" } });
		fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
		expect(dialog.getByText("Another shortcut has this name.")).toBeTruthy();
		fireEvent.click(dialog.getByRole("button", { name: "Remove shortcut" }));
		fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
		yield* Effect.promise(() => waitFor(() => expect(forms.edits).toHaveLength(1)));
		expect(forms.edits[0].presets).toEqual([
			{
				name: "",
				id: "default",
				rules: [
					{ ...blank, fieldId: "field-venue" },
					{ ...blank, fieldId: "field-company" },
					{ ...blank, fieldId: "field-rating" },
				],
			},
			{
				name: "Later",
				id: "shortcut-2",
				rules: [
					{ ...blank, fieldId: "field-company" },
					{ ...blank, fieldId: "field-venue" },
					{ ...blank, fieldId: "field-rating" },
				],
			},
		]);
	}),
);

it.live("keeps the person's form after another device changes their setup", () =>
	Effect.gen(function* () {
		const forms = mountForms({
			edit: (attempt) =>
				attempt === 1
					? Effect.fail(
							new AuthenticatedApiError({
								cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
							}),
						)
					: Effect.void,
		});
		yield* Effect.addFinalizer(() => Effect.promise(forms.view.dispose));
		const dialog = yield* openEditor();
		fireEvent.click(dialog.getByRole("button", { name: "Edit Venue" }));
		toggle("Required");
		fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
		yield* Effect.promise(() => dialog.findByText("Your forms changed on another device."));
		const keep = dialog.getByRole("button", { name: "Keep my changes" });
		yield* Effect.promise(() => waitFor(() => expect(keep.hasAttribute("disabled")).toBe(false)));
		fireEvent.click(keep);
		yield* Effect.promise(() => waitFor(() => expect(forms.edits).toHaveLength(2)));
		expect(forms.edits.map(({ expectedRevision }) => expectedRevision)).toEqual([7, 8]);
		expect(forms.edits[1].idempotencyKey).not.toBe(forms.edits[0].idempotencyKey);
		expect(forms.edits[1].presets).toEqual(forms.edits[0].presets);
	}),
);

it.live("asks for a structured answer without offering a default", () =>
	Effect.gen(function* () {
		const photos: TrackerField = { ...venue, kind: "photos", name: "Photos", id: "field-photos" };
		const forms = mountForms({
			fields: [venue, photos],
			saved: [
				{
					name: "",
					id: "default",
					rules: [
						{ ...blank, fieldId: "field-photos", initial: { kind: "photos", ids: ["photo-1"] } },
					],
				},
			],
		});
		yield* Effect.addFinalizer(() => Effect.promise(forms.view.dispose));
		const dialog = yield* openEditor();
		expect(dialog.getByRole("button", { name: "Edit Photos" })).toBeTruthy();
		fireEvent.click(dialog.getByRole("button", { name: "Edit Photos" }));
		yield* Effect.promise(() => dialog.findByRole("heading", { name: "Photos" }));
		expect(dialog.queryByText("Default answer")).toBeNull();
		toggle("Required");
		fireEvent.click(dialog.getByRole("button", { name: "All questions" }));
		fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
		yield* Effect.promise(() => waitFor(() => expect(forms.edits).toHaveLength(1)));
		expect(forms.edits[0].presets).toEqual([
			{
				name: "",
				id: "default",
				rules: [
					{ ...blank, required: true, fieldId: "field-photos" },
					{ ...blank, fieldId: "field-venue" },
				],
			},
		]);
	}),
);
