import { expect } from "bun:test";

import type { Question, QuestionSource } from "@ryot-io/contract/modules/applications/questions";
import type { TrackerField } from "@ryot-io/contract/modules/applications/trackers";
import { fireEvent, screen } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";

import { QuestionBuilder } from "./builder";

const field = (
	id: string,
	name: string,
	kind: TrackerField["kind"],
	options: TrackerField["options"] = [],
): TrackerField => ({ id, name, kind, options, maximum: null, retired: false });

const sources: readonly QuestionSource[] = [
	{
		key: "meals",
		name: "Meals",
		role: "entry",
		fields: [
			field("cuisine", "Cuisine", "choice", [
				{ id: "thai", name: "Thai", retired: false },
				{ id: "old", name: "Old", retired: true },
			]),
			field("shared", "Shared", "boolean"),
			field("cost", "Cost", "number"),
			field("dishes", "Dishes", "ratings"),
			field("place", "Place", "location"),
			{ ...field("gone", "Gone", "text"), retired: true },
		],
	},
	{ key: "gym", fields: [], role: "session", name: "Gym visits" },
	{ key: "trips", name: "Trips", role: "entry", fields: [field("stops", "Stops", "links")] },
];

const mount = Effect.acquireRelease(
	Effect.sync(() => {
		const runs: Question[] = [];
		const view = mountHostedTestScreen(
			<QuestionBuilder
				sources={sources}
				initial={undefined}
				onDraftChange={() => undefined}
				onRun={(question) => runs.push(question)}
			/>,
			{ layer: makeApplicationsApi(), query: () => Effect.succeed({ data: {} }) },
		);
		return { ...view, runs };
	}),
	(view) => Effect.promise(view.dispose),
);

const chooseOption = (combobox: RegExp, option: string) => {
	fireEvent.click(screen.getByRole("combobox", { name: combobox }));
	const choice = screen.getByRole("option", { name: new RegExp(`^${option}`) });
	fireEvent.pointerDown(choice, { pointerType: "mouse" });
	fireEvent.click(choice);
};

const ask = () => fireEvent.click(screen.getByRole("button", { name: "Ask" }));

it.live("asks for weeks counted by sessions, filtered by a choice option", () =>
	Effect.gen(function* () {
		const view = yield* mount;
		yield* Effect.promise(() => screen.findByRole("button", { name: "Ask" }));
		expect(screen.queryByRole("option", { name: "Gone" })).toBeNull();
		fireEvent.click(screen.getByRole("radio", { name: "Weeks" }));
		chooseOption(/^Only include/, "Cuisine");
		chooseOption(/^Answer/, "Thai");
		expect(screen.queryByRole("option", { name: "Old" })).toBeNull();
		fireEvent.click(screen.getByRole("radio", { name: "Set a number" }));
		chooseOption(/^Count/, "Gym visits");
		fireEvent.click(screen.getAllByRole("radio", { name: "At least" })[0]);
		fireEvent.change(screen.getByLabelText("Times"), { target: { value: "3" } });
		ask();
		expect(view.runs).toEqual([
			{
				group: "week",
				source: "meals",
				related: { source: "gym" },
				count: { value: 3, op: "atLeast" },
				filter: { op: "equals", value: "thai", field: "cuisine" },
			},
		]);
	}),
);

it.live("requires a trip source before asking about trips", () =>
	Effect.gen(function* () {
		const view = yield* mount;
		yield* Effect.promise(() => screen.findByRole("button", { name: "Ask" }));
		fireEvent.click(screen.getByRole("radio", { name: "Trips" }));
		ask();
		expect(view.runs).toEqual([]);
		expect(screen.getByRole("alert").textContent).toBe("Fill this in.");
		chooseOption(/^Trips from/, "Trips");
		chooseOption(/^Only include/, "Dishes");
		chooseOption(/^Add up/, "Cost");
		fireEvent.click(screen.getByRole("radio", { name: "Average" }));
		fireEvent.change(screen.getByLabelText(/^Unit/), { target: { value: "USD" } });
		chooseOption(/^Map/, "Place");
		ask();
		expect(view.runs).toEqual([
			{
				group: "trip",
				source: "meals",
				location: "place",
				related: { field: "stops", source: "trips" },
				filter: { value: true, op: "favorite", field: "dishes" },
				measure: { unit: "USD", field: "cost", aggregate: "average" },
			},
		]);
	}),
);

it.live("rejects a non-numeric number filter and accepts a yes-or-no answer", () =>
	Effect.gen(function* () {
		const view = yield* mount;
		yield* Effect.promise(() => screen.findByRole("button", { name: "Ask" }));
		expect(screen.queryByRole("radiogroup", { name: "How often" })).toBeNull();
		chooseOption(/^Only include/, "Cost");
		fireEvent.click(screen.getByRole("radio", { name: "At most" }));
		fireEvent.change(screen.getByLabelText("Answer"), { target: { value: "cheap" } });
		ask();
		expect(view.runs).toEqual([]);
		expect(screen.getByRole("alert").textContent).toBe("Enter a number.");
		fireEvent.change(screen.getByLabelText("Answer"), { target: { value: "12.5" } });
		ask();
		chooseOption(/^Only include/, "Shared");
		fireEvent.click(screen.getByRole("radio", { name: "No" }));
		ask();
		expect(view.runs).toEqual([
			{ group: "entry", source: "meals", filter: { value: 12.5, op: "atMost", field: "cost" } },
			{ group: "entry", source: "meals", filter: { op: "equals", value: false, field: "shared" } },
		]);
	}),
);

const mountWith = (initial: Question) =>
	Effect.acquireRelease(
		Effect.sync(() => {
			const runs: Question[] = [];
			const view = mountHostedTestScreen(
				<QuestionBuilder
					sources={sources}
					initial={initial}
					onDraftChange={() => undefined}
					onRun={(question) => runs.push(question)}
				/>,
				{ layer: makeApplicationsApi(), query: () => Effect.succeed({ data: {} }) },
			);
			return { ...view, runs };
		}),
		(view) => Effect.promise(view.dispose),
	).pipe(Effect.tap(() => Effect.promise(() => screen.findByRole("button", { name: "Ask" }))));

it.live("starts from a loaded trip question with every option in place", () =>
	Effect.gen(function* () {
		const trip: Question = {
			group: "trip",
			source: "meals",
			location: "place",
			related: { field: "stops", source: "trips" },
			filter: { value: true, op: "favorite", field: "dishes" },
			measure: { unit: "USD", field: "cost", aggregate: "average" },
		};
		const view = yield* mountWith(trip);
		expect(screen.getByLabelText(/^Unit/).getAttribute("value")).toBe("USD");
		ask();
		expect(view.runs).toEqual([trip]);
	}),
);

it.live("starts from a loaded counted question with its comparisons", () =>
	Effect.gen(function* () {
		const weeks: Question = {
			group: "week",
			source: "meals",
			related: { source: "gym" },
			count: { value: 3, op: "atMost" },
			filter: { value: 12.5, op: "atLeast", field: "cost" },
		};
		const view = yield* mountWith(weeks);
		expect(screen.getByLabelText("Answer").getAttribute("value")).toBe("12.5");
		expect(screen.getByLabelText("Times").getAttribute("value")).toBe("3");
		ask();
		expect(view.runs).toEqual([weeks]);
	}),
);

it.live("keeps defaults when a loaded question's tracker is missing", () =>
	Effect.gen(function* () {
		const view = yield* mountWith({ group: "month", source: "gone" });
		ask();
		expect(view.runs).toEqual([{ group: "entry", source: "meals" }]);
	}),
);

it.live("drops loaded options that no longer exist", () =>
	Effect.gen(function* () {
		const view = yield* mountWith({
			group: "item",
			source: "meals",
			location: "cost",
			count: { value: 2, op: "equals" },
			measure: { unit: "", field: "gone", aggregate: "sum" },
			filter: { op: "equals", value: "old", field: "cuisine" },
		});
		ask();
		expect(view.runs).toEqual([]);
		expect(screen.getByRole("alert").textContent).toBe("Fill this in.");
		chooseOption(/^Answer/, "Thai");
		ask();
		expect(view.runs).toEqual([
			{
				group: "item",
				source: "meals",
				count: { value: 2, op: "equals" },
				filter: { op: "equals", value: "thai", field: "cuisine" },
			},
		]);
	}),
);
