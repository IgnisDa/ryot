import { expect } from "bun:test";

import type { ContractRequest } from "@ryot-io/contract/client";
import type { HistoryRow, Journal } from "@ryot-io/contract/modules/applications/history";
import type {
	ApplicationArrangement,
	ApplicationDestination,
	ApplicationHome,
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
		readonly arrangement?: () => Effect.Effect<Arrangement, AuthenticatedApiError>;
		readonly unpinned?: (attempt: number) => Effect.Effect<void, AuthenticatedApiError>;
	} = {},
) => {
	const pins: Array<ContractRequest<"applications", "pinAction">> = [];
	let application: Application = {
		revision: 7,
		home: [shortcut],
		latestChange: null,
		applicationId: "application-1",
		actions: [{ action, title: testMessage("Record a reading") }],
		...options.application,
	};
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
					actionOptions: () =>
						Effect.succeed({
							pin: { configRevisionId: null, revisionId: "revision-1" },
							options: [{ unit: "°C", id: "temperature", name: "Room temperature" }],
						}),
					replaceHome: (_scope, request) =>
						Effect.sync(() => {
							application = {
								...application,
								latestChange: null,
								home: request.payload.home,
								revision: application.revision + 1,
							};
							return application;
						}),
					pinAction: (_scope, request) =>
						Effect.suspend(() => {
							pins.push(request);
							return options.unpinned?.(pins.length) ?? Effect.void;
						}).pipe(
							Effect.as({
								home: [],
								revision: 8,
								latestChange: null,
								applicationId: "application-1",
							}),
						),
				}),
			),
		},
	);
	const view = {
		...hosted,
		dispose: () => {
			globalThis.history.replaceState(null, "", "/");
			return hosted.dispose();
		},
	};
	return { view, pins };
};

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
