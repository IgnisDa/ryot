import { expect } from "bun:test";

import type { AppProfile } from "@ryot-io/contract/modules/applications/profiles";
import type { QuestionResult } from "@ryot-io/contract/modules/applications/questions";
import type {
	ApplicationArrangement,
	ApplicationDestination,
} from "@ryot-io/contract/modules/applications/schemas";
import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { makeApplicationsApi, makeUpgradeReportApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import type { EdgeResolution } from "#/modules/navigation/edge-intent";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";
import { fakeClientStorageLayer } from "#/persistence/storage.test-layer";

import { HomeScreen } from "./home-screen";

type Arrangement = typeof ApplicationArrangement.Type;

const profile = (overrides: Partial<AppProfile>): AppProfile => ({
	rule: null,
	revision: 1,
	id: "studio",
	start: "home",
	name: "Studio",
	isDefault: true,
	readOnly: false,
	theme: "inherit",
	...overrides,
});

const tracker = (id: string, name: string): ApplicationDestination => ({
	name,
	slug: id,
	search: [],
	icon: "list",
	summary: false,
	key: `t:${id}`,
	kind: "tracker",
	packageId: null,
	installationId: null,
	href: `/trackers/${id}`,
	tracker: { fields: true, actionHref: `/trackers/${id}?log=true` },
});

const definition = (id: string, kinds: readonly TrackerDefinition["fields"][number]["kind"][]) =>
	({
		id,
		name: id,
		revision: 1,
		retired: false,
		hintFieldId: null,
		itemName: "Place",
		entryName: "Visit",
		itemTypeId: `${id}-item`,
		fields: kinds.map((kind, index) => ({
			kind,
			options: [],
			maximum: null,
			retired: false,
			id: `field-${index}`,
			name: `Field ${index}`,
		})),
	}) satisfies TrackerDefinition;

const arrangement = (catalog: readonly ApplicationDestination[], active: readonly string[]) =>
	({
		active,
		catalog,
		revision: 3,
		canUndo: false,
		selection: null,
		applicationId: "application-1",
	}) satisfies Arrangement;

const emptyHome = {
	home: [],
	actions: [],
	revision: 1,
	canUndo: false,
	applicationId: "application-1",
};

const noResults: QuestionResult = {
	rows: [],
	total: 0,
	zone: "UTC",
	complete: true,
	nextOffset: null,
};

const edge: EdgeResolution = { compact: true, intent: "none", owner: "kernel" };
const mountStart = (options: {
	readonly app: AppProfile;
	readonly canUndo?: boolean;
	readonly readOnly?: boolean;
	readonly arrangement?: Arrangement;
	readonly run?: () => QuestionResult;
	readonly definitions?: readonly TrackerDefinition[];
}) => {
	const pages: string[] = [];
	const view = mountHostedTestScreen(
		<EdgeContext.Provider value={edge}>
			<HomeScreen compact readOnly={options.readOnly === true} />
		</EdgeContext.Provider>,
		{
			query: () => Effect.succeed({ data: {} }),
			routes: {
				"/history": <p>History page</p>,
				"/trackers/cafes": <p>Cafes tracker</p>,
				"/trackers/new": <p>New tracker editor</p>,
			},
			layer: Layer.mergeAll(
				fakeClientStorageLayer(),
				makeUpgradeReportApi({
					list: () =>
						Effect.succeed({
							rows: [],
							nextOffset: null,
							totals: { omitted: 0, pending: 0, attention: 0, transferred: 0 },
						}),
				}),
				makeApplicationsApi({
					trackers: () => Effect.succeed(options.definitions ?? []),
					appDirectory: () => Effect.succeed({ apps: [options.app] }),
					runQuestion: () => Effect.sync(() => options.run?.() ?? noResults),
					arrangement: () => Effect.succeed(options.arrangement ?? arrangement([], [])),
					get: () => Effect.succeed({ ...emptyHome, canUndo: options.canUndo === true }),
					photo: () => Effect.succeed({ data: "dGh1bWI=", mime: "image/jpeg" as const }),
					trackerPage: (_scope, request) =>
						Effect.sync(() => {
							pages.push(request.query.trackerId);
							const entry = (id: string, occurredAt: string, itemName: string) => ({
								id,
								itemName,
								occurredAt,
								revision: 1,
								itemId: `${id}-item`,
								trackerId: request.query.trackerId,
								answers: {
									"field-0": "Notes",
									"field-1": { ids: [`${id}-photo`], kind: "photos" as const },
								},
							});
							return {
								items: [],
								previous: null,
								nextItems: null,
								nextEntries: null,
								definition: definition(request.query.trackerId, ["text", "photos"]),
								entries: [
									entry("older", "2026-03-01T09:00:00.000Z", "Corner bakery"),
									entry("newer", "2026-05-01T09:00:00.000Z", "Harbor cafe"),
									{
										...entry("plain", "2026-06-01T09:00:00.000Z", "No photos"),
										answers: { "field-0": "Just words" },
									},
								],
							};
						}),
				}),
			),
		},
	);
	return Effect.acquireRelease(Effect.succeed({ ...view, pages }), () =>
		Effect.promise(view.dispose),
	);
};

const find = (role: string, name: string | RegExp) =>
	Effect.promise(() => screen.findByRole(role, { name }));

it.live("runs a session timer that ticks, pauses and resumes after leaving Home", () =>
	Effect.gen(function* () {
		const app = profile({ start: "session", id: "session-timer" });
		const first = yield* mountStart({ app });
		const timer = yield* Effect.promise(() => screen.findByRole("timer"));
		expect(timer.textContent).toBe("0:00:00");
		expect(screen.getByRole("button", { name: "Finish" }).hasAttribute("disabled")).toBe(true);
		fireEvent.click(yield* find("button", "Start"));
		yield* Effect.promise(() => first.advance("65 seconds"));
		yield* Effect.promise(() => waitFor(() => expect(timer.textContent).toBe("0:01:05")));
		fireEvent.click(screen.getByRole("button", { name: "Pause" }));
		yield* Effect.promise(() => first.advance("30 seconds"));
		expect(screen.getByRole("timer").textContent).toBe("0:01:05");
		yield* Effect.promise(first.dispose);

		yield* mountStart({ app });
		yield* find("button", "Resume");
		expect(screen.getByRole("timer").textContent).toBe("0:01:05");
		fireEvent.click(screen.getByRole("button", { name: "Finish" }));
		expect(screen.getByText("Session finished after 0:01:05.")).toBeTruthy();
		expect(screen.getByRole("timer").textContent).toBe("0:00:00");
		yield* find("button", "Start");
	}),
);

it.live("offers Undo latest change on session and photo starts of an imported app", () =>
	Effect.gen(function* () {
		const plain = yield* mountStart({ canUndo: true, app: profile({ start: "session" }) });
		yield* Effect.promise(() => screen.findByRole("timer"));
		expect(screen.queryByRole("button", { name: /^Undo latest change/ })).toBeNull();
		yield* Effect.promise(plain.dispose);
		for (const start of ["session", "photos"] as const) {
			const imported = yield* mountStart({
				canUndo: true,
				app: profile({ start, id: `imported-${start}`, templateSource: "evening-walks" }),
			});
			yield* find("button", /^Undo latest change/);
			yield* Effect.promise(imported.dispose);
		}
	}),
);

it.live("launches pinned trackers from a session", () =>
	Effect.gen(function* () {
		yield* mountStart({
			app: profile({ start: "session", id: "session-pins" }),
			arrangement: {
				...arrangement([tracker("cafes", "Cafes")], ["t:cafes"]),
				pinnedActions: ["t:cafes"],
			},
		});
		const record = yield* find("link", "Record in Cafes");
		expect(record.getAttribute("href")).toBe("/trackers/cafes?log=true");
		expect(screen.queryByRole("heading", { name: "Choose what to record" })).toBeNull();
	}),
);

it.live(
	"offers existing trackers, a new tracker or the assistant when a session has nothing to launch",
	() =>
		Effect.gen(function* () {
			yield* mountStart({
				app: profile({ start: "session", id: "session-empty" }),
				arrangement: arrangement([tracker("cafes", "Cafes")], ["t:cafes"]),
			});
			const start = within(
				(yield* find("heading", "Choose what to record")).closest("section") ?? document.body,
			);
			expect(start.getByRole("link", { name: "Cafes" }).getAttribute("href")).toBe(
				"/trackers/cafes",
			);
			expect(start.getByRole("link", { name: /Ask Ryo/ }).getAttribute("href")).toBe("/assistant");
			fireEvent.click(start.getByRole("link", { name: /Create a tracker/ }));
			yield* Effect.promise(() => screen.findByText("New tracker editor"));
		}),
);

it.live("keeps read-only apps to existing trackers", () =>
	Effect.gen(function* () {
		yield* mountStart({
			arrangement: arrangement([tracker("cafes", "Cafes")], ["t:cafes"]),
			app: profile({ readOnly: true, start: "session", id: "session-read-only" }),
		});
		yield* find("link", "Cafes");
		expect(screen.queryByRole("link", { name: /Create a tracker/ })).toBeNull();
		expect(screen.queryByRole("link", { name: /Ask Ryo/ })).toBeNull();
	}),
);

it.live("shows a photo journal from selected personal trackers, newest first", () =>
	Effect.gen(function* () {
		const view = yield* mountStart({
			app: profile({ id: "photos", start: "photos" }),
			definitions: [
				definition("cafes", ["text", "photos"]),
				definition("hidden", ["photos"]),
				definition("notes", ["text"]),
			],
			arrangement: arrangement(
				[tracker("cafes", "Cafes"), tracker("hidden", "Hidden"), tracker("notes", "Notes")],
				["t:cafes", "t:notes"],
			),
		});
		const journal = yield* find("list", "Photo journal");
		const entries = within(journal)
			.getAllByRole("heading")
			.map((heading) => heading.textContent);
		expect(entries).toEqual(["Harbor cafe", "Corner bakery"]);
		expect(view.pages).toEqual(["cafes"]);
		const date = within(journal).getByRole("link", { name: "May 1, 2026" });
		expect(date.getAttribute("href")).toBe("/history?key=t%3Anewer");
		yield* Effect.promise(() =>
			waitFor(() => expect(within(journal).getAllByRole("img")).toHaveLength(2)),
		);
		fireEvent.click(date);
		yield* Effect.promise(() => screen.findByText("History page"));
	}),
);

it.live("starts a photo app without photo trackers from the tracker choices", () =>
	Effect.gen(function* () {
		const view = yield* mountStart({
			definitions: [definition("notes", ["text"])],
			app: profile({ start: "photos", id: "photos-empty" }),
			arrangement: arrangement([tracker("notes", "Notes")], ["t:notes"]),
		});
		yield* find("heading", "Choose what to record");
		expect(view.pages).toEqual([]);
	}),
);

const gymWeekly = { name: "Gym this week", question: { group: "week", source: "t:gym" } } as const;

const gymResults = (): QuestionResult => ({
	total: 1,
	zone: "UTC",
	complete: true,
	nextOffset: null,
	rows: [{ count: 3, value: null, evidence: [], label: "Week of May 4" }],
});

const ruleSection = () =>
	find("heading", "Gym this week").pipe(
		Effect.map((heading) => heading.closest("section") ?? document.body),
		Effect.tap((rule) => Effect.promise(() => within(rule).findByText("Week of May 4"))),
	);

const follows = (first: Element, second: Element) =>
	(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

it.live("shows the app's rule below the usual Home sections", () =>
	Effect.gen(function* () {
		yield* mountStart({ run: gymResults, app: profile({ id: "rule", rule: gymWeekly }) });
		const rule = yield* ruleSection();
		expect(follows(yield* find("link", /^Import data/), rule)).toBe(true);
		expect(follows(rule, yield* find("button", "Customize Home"))).toBe(true);
	}),
);

it.live("shows the app's rule between session launches and the timer", () =>
	Effect.gen(function* () {
		yield* mountStart({
			run: gymResults,
			app: profile({ rule: gymWeekly, start: "session", id: "session-rule" }),
			arrangement: {
				...arrangement([tracker("cafes", "Cafes")], ["t:cafes"]),
				pinnedActions: ["t:cafes"],
			},
		});
		const rule = yield* ruleSection();
		expect(follows(yield* find("link", "Record in Cafes"), rule)).toBe(true);
		expect(follows(rule, screen.getByRole("timer"))).toBe(true);
	}),
);

it.live("shows the app's rule below the photo journal", () =>
	Effect.gen(function* () {
		yield* mountStart({
			run: gymResults,
			definitions: [definition("cafes", ["text", "photos"])],
			arrangement: arrangement([tracker("cafes", "Cafes")], ["t:cafes"]),
			app: profile({ rule: gymWeekly, start: "photos", id: "photos-rule" }),
		});
		const rule = yield* ruleSection();
		expect(follows(yield* find("list", "Photo journal"), rule)).toBe(true);
	}),
);

const openApp = (id: string) =>
	Effect.acquireRelease(
		Effect.sync(() => globalThis.history.replaceState(null, "", `/?app=${id}`)),
		() => Effect.sync(() => globalThis.history.replaceState(null, "", "/")),
	);

it.live("offers the assistant on a new app's empty Home", () =>
	Effect.gen(function* () {
		yield* openApp("fresh");
		yield* mountStart({ app: profile({ id: "fresh", isDefault: false }) });
		const ask = yield* find("link", /Ask Ryo/);
		expect(ask.getAttribute("href")).toBe("/assistant");
	}),
);

it.live("keeps the assistant off Personal and customized Homes", () =>
	Effect.gen(function* () {
		const personal = yield* mountStart({ app: profile({ id: "personal" }) });
		yield* find("link", /Import data/);
		expect(screen.queryByRole("link", { name: /Ask Ryo/ })).toBeNull();
		yield* Effect.promise(personal.dispose);

		yield* openApp("custom");
		yield* mountStart({
			app: profile({ id: "custom", isDefault: false }),
			arrangement: {
				...arrangement([], []),
				layout: {
					pages: null,
					actions: null,
					mode: "journal",
					summaries: null,
					sections: ["pages"],
				},
			},
		});
		yield* find("button", "Customize Home");
		expect(screen.queryByRole("link", { name: /Ask Ryo/ })).toBeNull();
	}),
);
