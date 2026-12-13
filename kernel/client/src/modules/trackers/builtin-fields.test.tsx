import { expect } from "bun:test";

import type { ContractRequest } from "@ryot-io/contract/client";
import { ApplicationConflict } from "@ryot-io/contract/modules/applications/schemas";
import type {
	TrackerField,
	TrackerFieldSet,
} from "@ryot-io/contract/modules/applications/trackers";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";

import { BuiltinFieldsEditor } from "./builtin-fields";

type Update = ContractRequest<"applications", "updateTrackerFields">["payload"];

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
	options: [{ name: "Alone", retired: false, id: "option-alone" }],
};
const mood: TrackerField = { ...venue, name: "Mood", retired: true, id: "field-mood" };

const sets: readonly TrackerFieldSet[] = [
	{ fields: [], revision: 2, kind: "item", name: "Movie", scope: "scope-movie" },
	{
		revision: 5,
		capture: true,
		kind: "event",
		name: "Watch",
		scope: "scope-watch",
		fields: [venue, company, mood],
	},
	{ revision: 1, kind: "event", name: "Rewatch", fields: [venue], scope: "scope-rewatch" },
];

const wideEdge = { compact: false, intent: "none", owner: "kernel" } as const;

const mountFields = (
	options: {
		readonly readOnly?: boolean;
		readonly update?: (attempt: number) => Effect.Effect<void, AuthenticatedApiError>;
	} = {},
) => {
	let current = sets;
	const reads: string[] = [];
	const updates: Update[] = [];
	const view = mountHostedTestScreen(
		<EdgeContext.Provider value={wideEdge}>
			<BuiltinFieldsEditor trackerKey="movies" readOnly={options.readOnly ?? false} />
		</EdgeContext.Provider>,
		{
			query: () => Effect.succeed({ data: {} }),
			layer: makeApplicationsApi({
				trackerFields: (_scope, request) =>
					Effect.sync(() => {
						reads.push(request.query.key);
						return current;
					}),
				updateTrackerFields: (_scope, request) =>
					Effect.suspend(() => {
						updates.push(request.payload);
						return options.update?.(updates.length) ?? Effect.void;
					}).pipe(
						Effect.map(() => {
							current = current.map((set) =>
								set.scope === request.payload.scope
									? { ...set, revision: set.revision + 1, fields: request.payload.fields }
									: set,
							);
							return current;
						}),
					),
			}),
		},
	);
	return {
		view,
		reads,
		updates,
		replace: (next: readonly TrackerFieldSet[]) => {
			current = next;
		},
	};
};

const chooseOption = (combobox: RegExp, option: RegExp) => {
	fireEvent.click(screen.getByRole("combobox", { name: combobox }));
	const choice = screen.getByRole("option", { name: option });
	fireEvent.pointerDown(choice, { pointerType: "mouse" });
	fireEvent.click(choice);
};

const isDisabled = (element: HTMLElement) =>
	element.hasAttribute("disabled") || element.getAttribute("aria-disabled") === "true";

it.live("edits, adds, archives and restores fields for the chosen type", () =>
	Effect.gen(function* () {
		const fields = mountFields();
		yield* Effect.addFinalizer(() => Effect.promise(fields.view.dispose));
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Movie" }));
		expect(fields.reads[0]).toBe("movies");
		expect(screen.getByText("Kept for each item, wherever you track it.")).toBeTruthy();
		expect(screen.queryByText(/scope-|field-/)).toBeNull();
		expect(screen.queryByRole("button", { name: "Customize form" })).toBeNull();
		chooseOption(/^Fields for/, /^Watch/);
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Watch" }));
		expect(screen.getByText("Asked each time you record an entry.")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Customize form" })).toBeTruthy();
		chooseOption(/^Fields for/, /^Rewatch/);
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Rewatch" }));
		expect(screen.queryByRole("button", { name: "Customize form" })).toBeNull();
		chooseOption(/^Fields for/, /^Watch/);
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Watch" }));
		expect(isDisabled(screen.getByRole("button", { name: "Save changes" }))).toBe(true);
		fireEvent.change(screen.getAllByLabelText("Field name")[0], { target: { value: " Cinema " } });
		fireEvent.click(screen.getByRole("button", { name: "Restore" }));
		fireEvent.click(screen.getByRole("button", { name: "Archive Alone" }));
		fireEvent.click(screen.getAllByRole("button", { name: "Archive field" })[1]);
		fireEvent.click(screen.getByRole("button", { name: "Add field" }));
		const number = yield* Effect.promise(() => screen.findByRole("menuitem", { name: "Number" }));
		for (const kind of ["Rated list", "Location", "Photos", "Links"]) {
			expect(screen.queryByRole("menuitem", { name: kind })).toBeNull();
		}
		fireEvent.click(number);
		fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
		expect(screen.getByText("Enter a name.")).toBeTruthy();
		expect(fields.updates).toEqual([]);
		fireEvent.change(screen.getAllByLabelText("Field name")[2], { target: { value: "Seat" } });
		fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
		yield* Effect.promise(() => screen.findByText("Changes saved."));
		expect(fields.updates).toHaveLength(1);
		const [update] = fields.updates;
		expect(update).toMatchObject({ revision: 5, key: "movies", scope: "scope-watch" });
		expect(update.fields).toMatchObject([
			{ name: "Cinema", id: "field-venue" },
			{ retired: true, id: "field-company", options: [{ retired: true, id: "option-alone" }] },
			{ retired: false, id: "field-mood" },
			{ name: "Seat", kind: "number", retired: false },
		]);
		expect(screen.queryByRole("button", { name: "Discard changes" })).toBeNull();
	}),
);

it.live("keeps the person's changes after another device changes the same fields", () =>
	Effect.gen(function* () {
		const fields = mountFields({
			update: (attempt) =>
				attempt === 1
					? Effect.fail(
							new AuthenticatedApiError({
								cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
							}),
						)
					: Effect.void,
		});
		yield* Effect.addFinalizer(() => Effect.promise(fields.view.dispose));
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Movie" }));
		chooseOption(/^Fields for/, /^Watch/);
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Watch" }));
		fireEvent.change(screen.getAllByLabelText("Field name")[0], { target: { value: "Cinema" } });
		const [movie, watch, rewatch] = sets;
		const rating: TrackerField = {
			...venue,
			maximum: 5,
			kind: "rating",
			name: "Rating",
			id: "field-rating",
		};
		fields.replace([movie, { ...watch, revision: 6, fields: [...watch.fields, rating] }, rewatch]);
		fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
		yield* Effect.promise(() => screen.findByText("Your trackers changed on another device."));
		yield* Effect.promise(() => waitFor(() => expect(fields.reads).toHaveLength(2)));
		expect(screen.queryByDisplayValue("Rating")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Keep my changes" }));
		yield* Effect.promise(() => screen.findByText("Changes saved."));
		expect(fields.updates.map(({ revision }) => revision)).toEqual([5, 6]);
		expect(fields.updates[1].fields.map(({ id, name }) => [id, name])).toEqual([
			["field-venue", "Cinema"],
			["field-company", "Company"],
			["field-mood", "Mood"],
			["field-rating", "Rating"],
		]);
	}),
);

it.live("takes the latest fields when the person discards their changes after a conflict", () =>
	Effect.gen(function* () {
		const fields = mountFields({
			update: () =>
				Effect.fail(
					new AuthenticatedApiError({
						cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
					}),
				),
		});
		yield* Effect.addFinalizer(() => Effect.promise(fields.view.dispose));
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Movie" }));
		fireEvent.click(screen.getByRole("button", { name: "Add field" }));
		fireEvent.click(yield* Effect.promise(() => screen.findByRole("menuitem", { name: "Text" })));
		fireEvent.change(screen.getByLabelText("Field name"), { target: { value: "Format" } });
		fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Use latest version" })),
		);
		yield* Effect.promise(() =>
			waitFor(() => expect(screen.queryByLabelText("Field name")).toBeNull()),
		);
		expect(screen.queryByText("Your trackers changed on another device.")).toBeNull();
		expect(fields.updates).toHaveLength(1);
	}),
);

it.live("shows the demo without allowing changes", () =>
	Effect.gen(function* () {
		const fields = mountFields({ readOnly: true });
		yield* Effect.addFinalizer(() => Effect.promise(fields.view.dispose));
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Movie" }));
		chooseOption(/^Fields for/, /^Watch/);
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Watch" }));
		expect(isDisabled(screen.getAllByLabelText("Field name")[0])).toBe(true);
		expect(isDisabled(screen.getByRole("button", { name: "Save changes" }))).toBe(true);
	}),
);
