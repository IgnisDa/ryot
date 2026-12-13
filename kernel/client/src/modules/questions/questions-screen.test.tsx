import { expect } from "bun:test";

import type {
	QuestionEdit,
	QuestionLibrary,
	QuestionResult,
	QuestionRun,
} from "@ryot-io/contract/modules/applications/questions";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";

import { QuestionsScreen } from "./questions-screen";

const edge = { compact: false, intent: "none", owner: "kernel" } as const;

const evenings = { group: "month", source: "meals" } as const;

const library = (overrides: Partial<QuestionLibrary> = {}): QuestionLibrary => ({
	saved: [],
	grants: [],
	revision: 4,
	sources: [{ fields: [], key: "meals", name: "Meals", role: "entry" }],
	...overrides,
});

const result = (overrides: Partial<QuestionResult> = {}): QuestionResult => ({
	total: 0,
	rows: [],
	zone: "UTC",
	complete: true,
	nextOffset: null,
	...overrides,
});

const mount = (options: {
	readonly library: QuestionLibrary;
	readonly run: (input: typeof QuestionRun.Type) => QuestionResult;
}) => {
	const runs: (typeof QuestionRun.Type)[] = [];
	const edits: QuestionEdit[] = [];
	const view = mountHostedTestScreen(
		<EdgeContext.Provider value={edge}>
			<QuestionsScreen />
		</EdgeContext.Provider>,
		{
			query: () => Effect.succeed({ data: {} }),
			routes: { "/history": <p>History page</p> },
			layer: makeApplicationsApi({
				questionLibrary: () => Effect.succeed(options.library),
				runQuestion: (_scope, request) =>
					Effect.sync(() => {
						runs.push(request.payload);
						return options.run(request.payload);
					}),
				editQuestions: (_scope, request) =>
					Effect.sync(() => {
						edits.push(request.payload);
						return { revision: request.payload.revision + 1 };
					}),
			}),
		},
	);
	return Effect.acquireRelease(Effect.succeed({ runs, edits }), () => Effect.promise(view.dispose));
};

const runSaved = (name: string) =>
	Effect.promise(() => screen.findByRole("button", { name: `Run ${name}` })).pipe(
		Effect.map((button) => fireEvent.click(button)),
	);

it.live("pages through results and links evidence to its history entry", () =>
	Effect.gen(function* () {
		const { runs } = yield* mount({
			library: library({ saved: [{ id: "q1", name: "Evenings", question: evenings }] }),
			run: (input) =>
				input.offset === undefined
					? result({
							total: 2,
							nextOffset: 1,
							rows: [
								{
									count: 3,
									value: null,
									label: "October",
									evidence: [
										{ key: "meal/1", favorites: [], title: "Pad thai", date: "2026-10-04" },
									],
								},
							],
						})
					: result({
							total: 2,
							rows: [
								{ count: 1, value: null, evidence: [], label: "November" },
								{
									count: 1,
									value: null,
									label: "October",
									evidence: [{ date: null, key: "meal/2", favorites: [], title: "Laksa" }],
								},
							],
						}),
		});
		yield* runSaved("Evenings");
		yield* Effect.promise(() => screen.findByText("2 results"));
		expect(screen.queryByRole("button", { name: "Save question" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Load more" }));
		yield* Effect.promise(() => screen.findByText("November"));
		expect(screen.getAllByText("October")).toHaveLength(2);
		expect(runs).toEqual([{ question: evenings }, { offset: 1, question: evenings }]);
		fireEvent.click(screen.getAllByRole("button", { name: "October, 1 entry" })[0]);
		const link = yield* Effect.promise(() => screen.findByRole("link", { name: /Pad thai/ }));
		expect(link.getAttribute("href")).toBe("/history?key=meal%2F1");
		fireEvent.click(link);
		yield* Effect.promise(() => screen.findByText("History page"));
	}),
);

it.live("tells incomplete results apart from no matches", () =>
	Effect.gen(function* () {
		const complete = { value: false };
		const { runs } = yield* mount({
			run: () => result({ complete: complete.value }),
			library: library({ saved: [{ id: "q1", name: "Evenings", question: evenings }] }),
		});
		yield* runSaved("Evenings");
		yield* Effect.promise(() => screen.findByText(/may be incomplete/));
		expect(screen.queryByText("No matches")).toBeNull();
		expect(screen.queryByText("0 results")).toBeNull();
		complete.value = true;
		yield* runSaved("Evenings");
		yield* Effect.promise(() => screen.findByText("No matches"));
		expect(screen.queryByText(/may be incomplete/)).toBeNull();
		complete.value = false;
		fireEvent.click(screen.getByRole("button", { name: "Run again" }));
		yield* Effect.promise(() => screen.findByText(/may be incomplete/));
		expect(runs).toHaveLength(3);
	}),
);

it.live("saves a new question against the library revision", () =>
	Effect.gen(function* () {
		const { edits } = yield* mount({ library: library(), run: () => result() });
		fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Ask" })));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Save question" })),
		);
		const dialog = yield* Effect.promise(() =>
			screen.findByRole("dialog", { name: "Name this question" }),
		);
		fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: " Dinners " } });
		fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
		yield* Effect.promise(() => waitFor(() => expect(edits).toHaveLength(1)));
		const [edit] = edits;
		expect(edit.revision).toBe(4);
		expect(edit.change.kind === "save" && edit.change.saved.name).toBe("Dinners");
		expect(edit.change.kind === "save" && edit.change.saved.question).toEqual({
			group: "entry",
			source: "meals",
		});
	}),
);

it.live("deletes a saved question after confirmation", () =>
	Effect.gen(function* () {
		const { edits } = yield* mount({
			run: () => result(),
			library: library({ saved: [{ id: "q1", name: "Evenings", question: evenings }] }),
		});
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Delete Evenings" })),
		);
		const dialog = yield* Effect.promise(() => screen.findByRole("alertdialog"));
		fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
		yield* Effect.promise(() => waitFor(() => expect(edits).toHaveLength(1)));
		expect(edits).toEqual([{ revision: 4, change: { id: "q1", kind: "delete" } }]);
	}),
);

it.live("loads a saved question into the builder and clears results once the draft changes", () =>
	Effect.gen(function* () {
		const places = { group: "item", source: "places", location: "spot" } as const;
		const { runs } = yield* mount({
			run: () => result(),
			library: library({
				saved: [{ id: "q1", name: "Places", question: places }],
				sources: [
					{ fields: [], key: "meals", name: "Meals", role: "entry" },
					{
						key: "places",
						role: "entry",
						name: "Places",
						fields: [
							{
								id: "spot",
								options: [],
								name: "Spot",
								maximum: null,
								retired: false,
								kind: "location",
							},
						],
					},
				],
			}),
		});
		yield* runSaved("Places");
		yield* Effect.promise(() => screen.findByText("No matches"));
		expect(screen.getByRole("combobox", { name: /^Tracker/ }).textContent).toContain("Places");
		expect(screen.getByRole("radio", { name: "Items" }).getAttribute("aria-checked")).toBe("true");
		expect(screen.getByRole("combobox", { name: /^Map/ }).textContent).toContain("Spot");
		fireEvent.click(screen.getByRole("button", { name: "Ask" }));
		yield* Effect.promise(() => waitFor(() => expect(runs).toHaveLength(2)));
		expect(runs).toEqual([{ question: places }, { question: places }]);
		fireEvent.click(screen.getByRole("radio", { name: "Months" }));
		expect(screen.queryByText("No matches")).toBeNull();
		expect(screen.queryByRole("button", { name: "Run again" })).toBeNull();
	}),
);
