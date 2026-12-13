import { expect } from "bun:test";

import type { PersonalNotes } from "@ryot-io/contract/modules/applications/history";
import { ApplicationConflict } from "@ryot-io/contract/modules/applications/schemas";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";

import { PersonalFields } from "./personal-fields";

const target = { kind: "event", id: "viewing-a" } as const;

const mountNotes = (notes: PersonalNotes, conflicts = 0) => {
	const writes: PersonalNotes[] = [];
	const view = mountHostedTestScreen(<PersonalFields notes={notes} />, {
		query: () => Effect.succeed({ data: {} }),
		layer: makeApplicationsApi({
			updateNotes: (_scope, request) =>
				Effect.suspend(() => {
					writes.push(request.payload);
					return writes.length <= conflicts
						? Effect.fail(
								new AuthenticatedApiError({
									cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
								}),
							)
						: Effect.succeed({ ...request.payload, revision: request.payload.revision + 1 });
				}),
		}),
	});
	return { view, writes };
};

const clearDrafts = Effect.addFinalizer(() => Effect.sync(() => sessionStorage.clear()));

const typeInto = (label: string, value: string) =>
	fireEvent.change(screen.getByLabelText(label), { target: { value } });

it.live("adds a shared field with a choice and answers it for this entry only", () =>
	Effect.gen(function* () {
		yield* clearDrafts;
		const { view, writes } = mountNotes({
			target,
			fields: [],
			answers: {},
			revision: 0,
			recordRevision: 2,
		});
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() => screen.findByRole("heading", { name: "This entry" }));
		fireEvent.click(screen.getByRole("button", { name: "Add field" }));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("menuitem", { name: "Several choices" })),
		);
		typeInto("Field name", "Watched with");
		fireEvent.click(screen.getByRole("button", { name: "Add choice" }));
		typeInto("Choice 1", "Maya");
		fireEvent.click(screen.getByRole("button", { name: "Done" }));
		fireEvent.click(screen.getByRole("button", { name: "Maya" }));
		fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
		yield* Effect.promise(() => waitFor(() => expect(writes).toHaveLength(1)));
		const [field] = writes[0].fields;
		expect(writes[0]).toEqual({
			target,
			revision: 0,
			followUp: null,
			recordRevision: 2,
			answers: { [field.id]: [field.options[0].id] },
			fields: [
				{
					id: field.id,
					maximum: null,
					retired: false,
					kind: "multiple",
					name: "Watched with",
					options: [{ name: "Maya", retired: false, id: field.options[0].id }],
				},
			],
		});
		yield* Effect.promise(() =>
			waitFor(() => expect(screen.queryByText("Unsaved changes")).toBeNull()),
		);
		expect(sessionStorage.length).toBe(0);
	}),
);

it.live("restores unsaved answers after a reload and keeps them on newer notes", () =>
	Effect.gen(function* () {
		yield* clearDrafts;
		const notes: PersonalNotes = {
			target,
			revision: 3,
			recordRevision: 1,
			answers: { old: "Historic" },
			fields: [
				{ id: "mood", options: [], name: "Mood", kind: "text", maximum: null, retired: false },
				{ id: "old", options: [], kind: "text", maximum: null, retired: true, name: "Earlier" },
			],
		};
		const first = mountNotes(notes);
		yield* Effect.promise(() => screen.findByRole("textbox", { name: "Mood" }));
		typeInto("Mood", "Calm");
		expect(screen.getByText("Unsaved changes")).toBeTruthy();
		expect(screen.getByText("No longer asked")).toBeTruthy();
		expect(screen.getByText("Historic")).toBeTruthy();
		yield* Effect.promise(first.view.dispose);

		const { view, writes } = mountNotes({
			...notes,
			revision: 4,
			answers: { mood: "Tired", old: "Historic" },
		});
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const mood = yield* Effect.promise(() => screen.findByRole("textbox", { name: "Mood" }));
		expect(mood).toHaveProperty("value", "Calm");
		expect(screen.getByText("These notes changed somewhere else.")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Save changes" })).toHaveProperty("disabled", true);
		fireEvent.click(screen.getByRole("button", { name: "Keep my changes" }));
		fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
		yield* Effect.promise(() => waitFor(() => expect(writes).toHaveLength(1)));
		expect(writes[0]).toMatchObject({ revision: 4, answers: { mood: "Calm", old: "Historic" } });
	}),
);

it.live("renames and archives choices by id and recovers from a conflicting save", () =>
	Effect.gen(function* () {
		yield* clearDrafts;
		const { view, writes } = mountNotes(
			{
				revision: 5,
				recordRevision: 9,
				answers: { with: ["maya"] },
				target: { kind: "item", id: "title-1" },
				fields: [
					{
						id: "with",
						maximum: null,
						retired: false,
						kind: "multiple",
						name: "Watched with",
						options: [
							{ id: "maya", name: "Maya", retired: false },
							{ id: "sam", name: "Sam", retired: false },
						],
					},
				],
			},
			1,
		);
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() => screen.findByRole("heading", { name: "This item" }));
		fireEvent.click(screen.getByRole("button", { name: "Edit fields" }));
		expect(screen.queryByRole("button", { name: "Add follow-up date" })).toBeNull();
		typeInto("Choice 1", "Maya R.");
		fireEvent.click(screen.getByRole("button", { name: "Archive Sam" }));
		expect(screen.getByText("Archived choices")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Done" }));
		expect(screen.getByRole("button", { name: "Maya R." })).toHaveProperty("ariaPressed", "true");
		expect(screen.queryByRole("button", { name: "Sam" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
		yield* Effect.promise(() => screen.findByText("These notes changed somewhere else."));
		fireEvent.click(screen.getByRole("button", { name: "Keep my changes" }));
		fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
		yield* Effect.promise(() => waitFor(() => expect(writes).toHaveLength(2)));
		expect(writes[1]).toMatchObject({
			revision: 5,
			recordRevision: 9,
			answers: { with: ["maya"] },
			fields: [
				{
					id: "with",
					options: [
						{ id: "maya", retired: false, name: "Maya R." },
						{ id: "sam", name: "Sam", retired: true },
					],
				},
			],
		});
	}),
);

const visitField = {
	id: "visit",
	maximum: null,
	name: "Visit",
	retired: false,
	kind: "choice",
	options: [
		{ id: "trim", name: "Trim", retired: false },
		{ id: "color", name: "Color", retired: false },
	],
} as const;

it.live("shows the next follow-up date without an answer and keeps an unsaved interval", () =>
	Effect.gen(function* () {
		yield* clearDrafts;
		const notes: PersonalNotes = {
			target,
			answers: {},
			revision: 2,
			recordRevision: 1,
			fields: [visitField],
			nextDate: "2026-12-27",
			followUp: { days: 14, fieldId: "visit", optionId: "trim" },
		};
		const first = mountNotes(notes);
		yield* Effect.promise(() => screen.findByText("Sun, Dec 27, 2026"));
		expect(screen.getByText("14 days after your latest entry with Trim")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Edit fields" }));
		typeInto("Days later", "");
		fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
		expect(screen.getByText("Enter a whole number from 1 to 3,650.")).toBeTruthy();
		typeInto("Days later", "30");
		fireEvent.click(screen.getByRole("button", { name: "Done" }));
		expect(screen.getByText("Save to see the date")).toBeTruthy();
		yield* Effect.promise(first.view.dispose);

		const { view, writes } = mountNotes(notes);
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() => screen.findByText("30 days after your latest entry with Trim"));
		fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
		yield* Effect.promise(() => waitFor(() => expect(writes).toHaveLength(1)));
		expect(writes[0]).toEqual({
			target,
			answers: {},
			revision: 2,
			recordRevision: 1,
			fields: [visitField],
			followUp: { days: 30, fieldId: "visit", optionId: "trim" },
		});
		yield* Effect.promise(() => screen.findByText("No date yet"));
	}),
);

it.live(
	"adds a follow-up date through a conflicting save and keeps it when its field is archived",
	() =>
		Effect.gen(function* () {
			yield* clearDrafts;
			const { view, writes } = mountNotes(
				{ target, answers: {}, revision: 6, recordRevision: 3, fields: [visitField] },
				1,
			);
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			fireEvent.click(
				yield* Effect.promise(() => screen.findByRole("button", { name: "Edit fields" })),
			);
			fireEvent.click(screen.getByRole("button", { name: "Add follow-up date" }));
			fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
			yield* Effect.promise(() => screen.findByText("These notes changed somewhere else."));
			fireEvent.click(screen.getByRole("button", { name: "Keep my changes" }));
			fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
			yield* Effect.promise(() => waitFor(() => expect(writes).toHaveLength(2)));
			expect(writes[1]).toMatchObject({
				revision: 6,
				followUp: { days: 14, fieldId: "visit", optionId: "trim" },
			});
			yield* Effect.promise(() => screen.findByText("No date yet"));

			fireEvent.click(screen.getByRole("button", { name: "Edit fields" }));
			fireEvent.click(screen.getByRole("button", { name: "Archive field" }));
			expect(
				screen.getByText("Trim is no longer asked. Earlier entries still count."),
			).toBeTruthy();
			fireEvent.click(screen.getByRole("button", { name: "Done" }));
			expect(screen.getByText("No date yet")).toBeTruthy();
			expect(screen.getByText("14 days after your latest entry with Trim")).toBeTruthy();
			fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
			yield* Effect.promise(() => waitFor(() => expect(writes).toHaveLength(3)));
			expect(writes[2]).toMatchObject({
				revision: 7,
				fields: [{ id: "visit", retired: true }],
				followUp: { days: 14, fieldId: "visit", optionId: "trim" },
			});

			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByText("Unsaved changes")).toBeNull()),
			);
			fireEvent.click(screen.getByRole("button", { name: "Edit fields" }));
			fireEvent.click(screen.getByRole("button", { name: "Remove follow-up date" }));
			fireEvent.click(screen.getByRole("button", { name: "Done" }));
			expect(screen.queryByText("Follow-up date")).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
			yield* Effect.promise(() => waitFor(() => expect(writes).toHaveLength(4)));
			expect(writes[3]).toMatchObject({ revision: 8, followUp: null });
		}),
);

it.live("keeps the follow-up date and its next date when its choice is archived", () =>
	Effect.gen(function* () {
		yield* clearDrafts;
		const { view, writes } = mountNotes({
			target,
			answers: {},
			revision: 2,
			recordRevision: 1,
			fields: [visitField],
			nextDate: "2026-12-27",
			followUp: { days: 14, fieldId: "visit", optionId: "trim" },
		});
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() => screen.findByText("Sun, Dec 27, 2026"));
		fireEvent.click(screen.getByRole("button", { name: "Edit fields" }));
		fireEvent.click(screen.getByRole("button", { name: "Archive Trim" }));
		expect(screen.getByText("Trim is no longer asked. Earlier entries still count.")).toBeTruthy();
		expect(screen.getByLabelText("Days later")).toHaveProperty("value", "14");
		fireEvent.click(screen.getByRole("button", { name: "Done" }));
		expect(screen.getByText("Sun, Dec 27, 2026")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
		yield* Effect.promise(() => waitFor(() => expect(writes).toHaveLength(1)));
		expect(writes[0]).toMatchObject({
			followUp: { days: 14, fieldId: "visit", optionId: "trim" },
			fields: [
				{
					id: "visit",
					retired: false,
					options: [
						{ id: "trim", retired: true },
						{ id: "color", retired: false },
					],
				},
			],
		});
	}),
);
