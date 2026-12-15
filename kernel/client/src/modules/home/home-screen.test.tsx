import { expect } from "bun:test";

import type { ContractRequest } from "@ryot-io/contract/client";
import type { HistoryRow, Journal } from "@ryot-io/contract/modules/applications/history";
import {
	type ApplicationArrangement,
	ApplicationConflict,
	type ApplicationDestination,
	type ApplicationHome,
} from "@ryot-io/contract/modules/applications/schemas";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeApplicationsApi, makeUpgradeReportApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { testMessage, testMessageCatalog } from "#/modules/i18n/provider.test-support";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";
import { fakeClientStorageLayer } from "#/persistence/storage.test-layer";

import { HomeScreen } from "./home-screen";

type Application = typeof ApplicationHome.Type;
type Arrangement = typeof ApplicationArrangement.Type;

const packageId = PluginPackageId.make("test/garden");
const destination = (
	key: string,
	name: string,
	overrides: Partial<ApplicationDestination> = {},
): ApplicationDestination => ({
	key,
	name,
	packageId,
	slug: key,
	search: [],
	kind: "view",
	icon: "folder",
	href: `/v/p/test/garden/${key}`,
	installationId: "installation-garden",
	...overrides,
});
const catalog = [
	destination("seedlings", "Seedlings"),
	destination("harvests", "Harvests", { kind: "collection" }),
];
const arranged: Arrangement = {
	catalog,
	revision: 7,
	canUndo: false,
	selection: null,
	applicationId: "application-1",
	active: ["seedlings", "harvests"],
};
const action = {
	operationSlug: "record-reading",
	installationId: "installation-climate",
	packageId: PluginPackageId.make("test/climate"),
};
const shortcut = { action, optionId: "temperature", id: "6f1c3c1e-8a52-4d47-9d1f-4b8f6f0f6d11" };

const edge = { compact: false, intent: "none", owner: "kernel" } as const;

const emptyJournal: Journal = { recent: [] };

const garden = {
	rule: null,
	revision: 0,
	id: "garden",
	start: "home",
	name: "Garden",
	readOnly: false,
	isDefault: false,
	theme: "inherit",
} as const;

const mountHome = (
	options: {
		readonly personal?: boolean;
		readonly readOnly?: boolean;
		readonly application?: Partial<Application>;
		readonly journal?: () => Effect.Effect<Journal, AuthenticatedApiError>;
		readonly undo?: (attempt: number) => undefined | AuthenticatedApiError;
		readonly arrangement?: () => Effect.Effect<Arrangement, AuthenticatedApiError>;
		readonly unpinned?: (attempt: number) => Effect.Effect<void, AuthenticatedApiError>;
	} = {},
) => {
	const pins: Array<ContractRequest<"applications", "pinAction">> = [];
	const undone: Array<ContractRequest<"applications", "undoHome">> = [];
	let application: Application = {
		revision: 7,
		canUndo: false,
		home: [shortcut],
		applicationId: "application-1",
		actions: [{ action, title: testMessage("Record a reading") }],
		...options.application,
	};
	let previousHome = application.home;
	const change = (home: Application["home"], canUndo: boolean): Application => ({
		home,
		canUndo,
		actions: application.actions,
		revision: application.revision + 1,
		applicationId: application.applicationId,
	});
	globalThis.history.replaceState(null, "", options.personal === true ? "/" : "/?app=garden");
	const hosted = mountHostedTestScreen(
		<EdgeContext.Provider value={edge}>
			<HomeScreen compact={false} sections={null} readOnly={options.readOnly === true} />
		</EdgeContext.Provider>,
		{
			query: () => Effect.succeed({ data: {} }),
			catalogs: [testMessageCatalog("Record a reading")],
			routes: { "/trackers/movies/new": <p>New movie entry</p> },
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
					...(options.personal === true
						? {}
						: { appDirectory: () => Effect.succeed({ apps: [garden] }) }),
					get: () => Effect.sync(() => application),
					journal: () => Effect.suspend(() => options.journal?.() ?? Effect.succeed(emptyJournal)),
					arrangement: () =>
						Effect.suspend(() => options.arrangement?.() ?? Effect.succeed(arranged)),
					replaceHome: (_scope, request) =>
						Effect.sync(() => {
							previousHome = application.home;
							application = change(request.payload.home, true);
							return application;
						}),
					actionOptions: () =>
						Effect.succeed({
							pin: { configRevisionId: null, revisionId: "revision-1" },
							options: [{ unit: "°C", id: "temperature", name: "Room temperature" }],
						}),
					pinAction: (_scope, request) =>
						Effect.suspend(() => {
							pins.push(request);
							return options.unpinned?.(pins.length) ?? Effect.void;
						}).pipe(
							Effect.as({ home: [], revision: 8, canUndo: true, applicationId: "application-1" }),
						),
					undoHome: (_scope, request) =>
						Effect.suspend(() => {
							undone.push(request);
							const failure = options.undo?.(undone.length);
							if (failure !== undefined) {
								return Effect.fail(failure);
							}
							application = change(previousHome, false);
							return Effect.succeed(application);
						}),
				}),
			),
		},
	);
	const replaceApplication = (next: Partial<Application>) => {
		application = { ...application, ...next };
	};
	const view = {
		...hosted,
		dispose: () => {
			globalThis.history.replaceState(null, "", "/");
			return hosted.dispose();
		},
	};
	return { view, pins, undone, replaceApplication };
};

const staleUndo = () =>
	new AuthenticatedApiError({
		cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
	});

const confirmUndo = Effect.fnUntraced(function* (detail: string) {
	fireEvent.click(
		yield* Effect.promise(() => screen.findByRole("button", { name: /^Undo latest change/ })),
	);
	const dialog = yield* Effect.promise(() =>
		screen.findByRole("alertdialog", { name: "Undo your latest change?" }),
	);
	expect(within(dialog).getByText(detail)).toBeTruthy();
	fireEvent.click(within(dialog).getByRole("button", { name: "Undo" }));
});

it.live("undoes a tracker created before reload", () =>
	Effect.gen(function* () {
		const home = mountHome({
			application: { canUndo: true, undoTracker: { name: "Sleep", kind: "create" } },
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const undo = yield* Effect.promise(() =>
			screen.findByRole("button", { name: /^Undo latest change/ }),
		);
		expect(within(undo).getByText("Created Sleep")).toBeTruthy();
		yield* confirmUndo(
			"Sleep will be archived. Its pages leave Home and navigation. Entries stay in your history.",
		);
		yield* Effect.promise(() => screen.findByText("Undid your latest change."));
		expect(home.undone.map(({ payload }) => payload.expectedRevision)).toEqual([7]);
		expect(screen.queryByRole("button", { name: /^Undo latest change/ })).toBeNull();
	}),
);

it.live("keeps a stale undo from overwriting a newer change", () =>
	Effect.gen(function* () {
		const home = mountHome({
			undo: (attempt) => (attempt === 1 ? staleUndo() : undefined),
			application: { canUndo: true, undoTracker: { name: "Sleep", kind: "create" } },
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: /^Undo latest change/ })),
		);
		yield* Effect.promise(() => screen.findByRole("alertdialog"));
		home.replaceApplication({ revision: 8, undoTracker: { name: "Sleep", kind: "change" } });
		fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Undo" }));
		yield* Effect.promise(() => screen.findByText("Home changed on another device."));
		expect(screen.queryByRole("alertdialog")).toBeNull();
		yield* Effect.promise(() => screen.findByText("Changed Sleep"));
		yield* confirmUndo(
			"Sleep will go back to how it was before your latest change. Entries stay in your history.",
		);
		yield* Effect.promise(() => screen.findByText("Undid your latest change."));
		expect(home.undone.map(({ payload }) => payload.expectedRevision)).toEqual([7, 8]);
		expect(home.undone[1].payload.idempotencyKey).not.toBe(home.undone[0].payload.idempotencyKey);
	}),
);

it.live("offers one Undo for a shortcut change and restores the shortcut", () =>
	Effect.gen(function* () {
		const home = mountHome();
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		fireEvent.click(
			yield* Effect.promise(() =>
				screen.findByRole("button", { name: "Options for Room temperature" }),
			),
		);
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("menuitem", { name: "Remove from Home" })),
		);
		yield* Effect.promise(() => screen.findByText("Removed Room temperature from Home"));
		yield* Effect.promise(() => screen.findByRole("button", { name: /^Undo latest change/ }));
		expect(screen.getAllByRole("button", { name: /Undo/ })).toHaveLength(1);
		yield* confirmUndo(
			"Home and navigation will go back to how they were before your latest change. Entries stay in your history.",
		);
		yield* Effect.promise(() => screen.findByRole("button", { name: /^Room temperature/ }));
		expect(home.undone.map(({ payload }) => payload.expectedRevision)).toEqual([8]);
		expect(screen.queryByText("Removed Room temperature from Home")).toBeNull();
	}),
);

const movies = destination("movies", "Movies", {
	kind: "tracker",
	href: "/trackers/movies",
	tracker: { fields: true, actionHref: "/trackers/movies/new" },
});
const books = destination("books", "Books", {
	kind: "tracker",
	href: "/trackers/books",
	tracker: { fields: true, actionHref: "/trackers/books/new" },
});

it.live("puts pinned trackers first and removes one from Home", () =>
	Effect.gen(function* () {
		let current: Arrangement = {
			...arranged,
			active: ["seedlings", "movies"],
			catalog: [...catalog, movies, books],
			pinnedActions: ["missing", "books", "movies"],
		};
		const home = mountHome({
			arrangement: () => Effect.succeed(current),
			unpinned: (attempt) =>
				attempt === 1
					? Effect.fail(new AuthenticatedApiError({ cause: "Connection lost" }))
					: Effect.sync(() => {
							current = { ...current, revision: 8, pinnedActions: ["missing", "books"] };
						}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const pinned = yield* Effect.promise(() => screen.findByRole("list", { name: "Pinned" }));
		const record = within(pinned).getByRole("link", { name: "Record in Movies" });
		expect(within(pinned).getAllByRole("link")).toEqual([record]);
		expect(record.getAttribute("href")).toBe("/trackers/movies/new");
		const remove = Effect.fnUntraced(function* () {
			fireEvent.click(within(pinned).getByRole("button", { name: "Options for Movies" }));
			fireEvent.click(
				yield* Effect.promise(() => screen.findByRole("menuitem", { name: "Remove from Home" })),
			);
		});
		yield* remove();
		yield* Effect.promise(() => screen.findByText("Couldn't update Home. Try again."));
		yield* remove();
		yield* Effect.promise(() =>
			waitFor(() => expect(screen.queryByRole("list", { name: "Pinned" })).toBeNull()),
		);
		const [first, second] = home.pins.map((request) => request.payload);
		expect(first).toMatchObject({ key: "movies", pinned: false, expectedRevision: 7 });
		expect(second.idempotencyKey).toBe(first.idempotencyKey);
		yield* Effect.promise(() => screen.findByRole("button", { name: /^Room temperature/ }));
	}),
);

it.live("opens a pinned tracker's entry form", () =>
	Effect.gen(function* () {
		const home = mountHome({
			arrangement: () =>
				Effect.succeed({
					...arranged,
					active: ["movies"],
					pinnedActions: ["movies"],
					catalog: [...catalog, movies],
				}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("link", { name: "Record in Movies" })),
		);
		yield* Effect.promise(() => screen.findByText("New movie entry"));
	}),
);

it.live("shrinks empty shortcuts to an add button below pinned trackers", () =>
	Effect.gen(function* () {
		const home = mountHome({
			application: { home: [] },
			arrangement: () =>
				Effect.succeed({
					...arranged,
					active: ["movies"],
					pinnedActions: ["movies"],
					catalog: [...catalog, movies],
				}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const shortcuts = yield* Effect.promise(() =>
			screen.findByRole("region", { name: "Shortcuts" }),
		);
		expect(within(shortcuts).queryByText("No shortcuts yet")).toBeNull();
		fireEvent.click(within(shortcuts).getByRole("button", { name: "Add shortcut" }));
		yield* Effect.promise(() => screen.findByRole("dialog", { name: "Add shortcut" }));
	}),
);

const walk: HistoryRow = {
	item: null,
	href: null,
	event: null,
	details: [],
	key: "t:walk",
	label: "Walks",
	dateOnly: true,
	source: "recorded",
	title: "Morning walk",
	localDate: "2024-03-04",
	occurredAt: "2024-03-04T00:00:00.000Z",
};

const journaling: Arrangement = {
	...arranged,
	active: ["seedlings", "movies", "books"],
	catalog: [
		...catalog,
		movies,
		destination("books", "Books", {
			kind: "tracker",
			href: "/trackers/books",
			tracker: { fields: true, suggested: true, actionHref: "/trackers/books/new" },
		}),
	],
};

it.live("welcomes a new Personal journal with ways to start", () =>
	Effect.gen(function* () {
		const home = mountHome({
			personal: true,
			application: { home: [] },
			arrangement: () => Effect.succeed(journaling),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const heading = yield* Effect.promise(() =>
			screen.findByRole("heading", { name: "What would you like to track?" }),
		);
		const options = heading.parentElement ?? document.body;
		expect(
			within(options)
				.getAllByRole("link")
				.map((link) => [
					link.getAttribute("aria-label") ?? link.textContent,
					link.getAttribute("href"),
				]),
		).toEqual([
			["Record in Books", "/trackers/books/new"],
			["Record in Movies", "/trackers/movies/new"],
			["Something elseAsk Ryo to set it up", "/assistant"],
		]);
		expect(screen.getByRole("link", { name: /^Import data/ }).getAttribute("href")).toBe(
			"/settings/import-data",
		);
		expect(screen.getByRole("link", { name: "Restore a backup" }).getAttribute("href")).toBe(
			"/settings/backups",
		);
		expect(screen.queryByRole("heading", { name: "Recently" })).toBeNull();
	}),
);

it.live("leads a Personal journal with what was recorded and keeps shortcuts and pins", () =>
	Effect.gen(function* () {
		const home = mountHome({
			personal: true,
			journal: () => Effect.succeed({ ...emptyJournal, recent: [walk] }),
			arrangement: () => Effect.succeed({ ...journaling, pinnedActions: ["movies"] }),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Recently" }));
		yield* Effect.promise(() => screen.findByRole("button", { name: /^Room temperature/ }));
		expect(screen.getByText("Morning walk")).toBeTruthy();
		expect(screen.queryByRole("heading", { name: "What would you like to track?" })).toBeNull();
		expect(
			within(screen.getByRole("list", { name: "Pinned" }))
				.getAllByRole("link")
				.map((link) => link.getAttribute("aria-label")),
		).toEqual(["Record in Movies"]);
		fireEvent.click(screen.getByRole("button", { name: "Log" }));
		const log = screen.getByRole("dialog", { name: "Log" });
		expect(within(log).getByRole("link", { name: "Record in Books" })).toBeTruthy();
		expect(within(log).getByRole("link", { name: "Record in Movies" })).toBeTruthy();
		fireEvent.click(within(log).getByRole("button", { name: "Close" }));
		yield* Effect.promise(() =>
			waitFor(() => expect(screen.queryByRole("dialog", { name: "Log" })).toBeNull()),
		);
	}),
);

it.live("retries a Personal journal that couldn't load", () =>
	Effect.gen(function* () {
		const connection = { lost: true };
		const home = mountHome({
			personal: true,
			arrangement: () => Effect.succeed(journaling),
			journal: () =>
				connection.lost
					? Effect.fail(new AuthenticatedApiError({ cause: "Connection lost" }))
					: Effect.succeed({ ...emptyJournal, recent: [walk] }),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByText("Couldn't load your journal."));
		expect(screen.getByRole("button", { name: "Log" })).toBeTruthy();
		connection.lost = false;
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Recently" }));
	}),
);
