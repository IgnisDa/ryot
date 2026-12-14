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
import { HttpClient, HttpClientResponse } from "effect/http";

import { AuthenticatedApiError, makeAuthenticatedApi } from "#/api/authenticated";
import { makeApplicationsApi, makeUpgradeReportApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { makeOAuthTokenServiceStub } from "#/modules/auth/token-service.test-layer";
import { testMessage, testMessageCatalog } from "#/modules/i18n/provider.test-support";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";
import { fakeClientStorageLayer } from "#/persistence/storage.test-layer";

import { HomeScreen } from "./home-screen";

type Application = typeof ApplicationHome.Type;
type Arrangement = typeof ApplicationArrangement.Type;
type SummaryReply = null | "failed" | "unavailable" | { readonly name: string };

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
	summary: false,
	href: `/v/p/test/garden/${key}`,
	installationId: "installation-garden",
	...overrides,
});
const catalog = [
	destination("seedlings", "Seedlings", { summary: true }),
	destination("harvests", "Harvests", { summary: true, kind: "collection" }),
	destination("overview", "Garden", { kind: "overview", href: "/p/test/garden" }),
];
const arranged: Arrangement = {
	catalog,
	revision: 7,
	canUndo: false,
	selection: null,
	applicationId: "application-1",
	active: ["seedlings", "removed-page", "harvests", "overview"],
};
const action = {
	operationSlug: "record-reading",
	installationId: "installation-climate",
	packageId: PluginPackageId.make("test/climate"),
};
const shortcut = { action, optionId: "temperature", id: "6f1c3c1e-8a52-4d47-9d1f-4b8f6f0f6d11" };

const tokens = makeOAuthTokenServiceStub({
	accessToken: () => Effect.succeed("test.eyJzdWIiOiJ1c2VyLTEifQ.signature"),
});

const edge = { compact: false, intent: "none", owner: "kernel" } as const;

const emptyJournal: Journal = { recent: [], ongoing: [], memories: [] };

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
		readonly summary?: (key: string, attempt: number) => SummaryReply;
		readonly journal?: () => Effect.Effect<Journal, AuthenticatedApiError>;
		readonly undo?: (attempt: number) => undefined | AuthenticatedApiError;
		readonly arrangement?: () => Effect.Effect<Arrangement, AuthenticatedApiError>;
		readonly selected?: (attempt: number) => Effect.Effect<void, AuthenticatedApiError>;
		readonly unpinned?: (attempt: number) => Effect.Effect<void, AuthenticatedApiError>;
		readonly arranged?: (attempt: number) => Effect.Effect<void, AuthenticatedApiError>;
	} = {},
) => {
	const layouts: Array<ContractRequest<"applications", "editLayout">> = [];
	const selections: Array<ContractRequest<"applications", "replaceSelection">> = [];
	const pins: Array<ContractRequest<"applications", "pinAction">> = [];
	const undone: Array<ContractRequest<"applications", "undoHome">> = [];
	const journals = { count: 0 };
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
	const summaryAttempts = new Map<string, number>();
	const http = HttpClient.make((request, url) => {
		const key = url.searchParams.get("key") ?? "";
		const attempt = (summaryAttempts.get(key) ?? 0) + 1;
		summaryAttempts.set(key, attempt);
		const reply = options.summary?.(key, attempt) ?? null;
		let response = Response.json({ item: null });
		if (reply === "failed") {
			response = new Response("unavailable", { status: 503 });
		} else if (reply === "unavailable") {
			response = Response.json(
				{ _tag: "ApplicationActionUnavailable", reason: { code: "action-unavailable" } },
				{ status: 404 },
			);
		} else if (reply !== null) {
			response = Response.json({ item: { name: reply.name, entityId: `entity-${key}` } });
		}
		return Effect.succeed(HttpClientResponse.fromWeb(request, response));
	});
	globalThis.history.replaceState(null, "", options.personal === true ? "/" : "/?app=garden");
	const hosted = mountHostedTestScreen(
		<EdgeContext.Provider value={edge}>
			<HomeScreen compact={false} readOnly={options.readOnly === true} />
		</EdgeContext.Provider>,
		{
			query: () => Effect.succeed({ data: {} }),
			catalogs: [testMessageCatalog("Record a reading")],
			routes: {
				"/trackers/new": <p>New tracker editor</p>,
				"/trackers/movies/new": <p>New movie entry</p>,
				"/v/p/test/garden/seedlings": <p>Seedlings page</p>,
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
					...(options.personal === true
						? {}
						: { appDirectory: () => Effect.succeed({ apps: [garden] }) }),
					get: () => Effect.sync(() => application),
					arrangement: () =>
						Effect.suspend(() => options.arrangement?.() ?? Effect.succeed(arranged)),
					summary: (scope, request) =>
						makeAuthenticatedApi(tokens, http).run(scope, (client) =>
							client.applications.summary(request),
						),
					journal: () =>
						Effect.suspend(() => {
							journals.count += 1;
							return options.journal?.() ?? Effect.succeed(emptyJournal);
						}),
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
					editLayout: (_scope, request) =>
						Effect.suspend(() => {
							layouts.push(request);
							return options.arranged?.(layouts.length) ?? Effect.void;
						}).pipe(
							Effect.as({ home: [], revision: 8, canUndo: true, applicationId: "application-1" }),
						),
					replaceSelection: (_scope, request) =>
						Effect.suspend(() => {
							selections.push(request);
							return options.selected?.(selections.length) ?? Effect.void;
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
	return { view, pins, undone, layouts, journals, selections, summaryAttempts, replaceApplication };
};

const pageNames = () =>
	within(screen.getByRole("list", { name: "Pages" }))
		.getAllByRole("link")
		.map((link) => link.textContent);

it.live("shows arranged pages in order with their latest items", () =>
	Effect.gen(function* () {
		const home = mountHome({
			summary: (key) => (key === "seedlings" ? { name: "Tomato, cherry" } : null),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const latest = yield* Effect.promise(() =>
			screen.findByRole("link", { name: "Tomato, cherry" }),
		);
		expect(latest.getAttribute("href")).toBe("/e/entity-seedlings");
		yield* Effect.promise(() => waitFor(() => expect(home.summaryAttempts.size).toBe(2)));
		expect(
			within(screen.getByRole("list", { name: "Latest" }))
				.getAllByRole("link")
				.map((link) => link.textContent),
		).toEqual(["Seedlings", "Tomato, cherry"]);
		expect(screen.queryByText("Nothing here yet")).toBeNull();
		expect(pageNames()).toEqual(["Seedlings", "Page unavailable", "Harvests", "Garden"]);
		expect(screen.getByRole("link", { name: /^Page unavailable/ }).getAttribute("href")).toBe(
			"/navigation?section=shown",
		);
		expect(new Set(home.summaryAttempts.keys())).toEqual(new Set(["harvests", "seedlings"]));
		expect(screen.getByRole("link", { name: "History" }).getAttribute("href")).toBe("/history");
		fireEvent.click(within(screen.getByRole("list", { name: "Pages" })).getByText("Seedlings"));
		yield* Effect.promise(() => screen.findByText("Seedlings page"));
	}),
);

it.live("lets the person create a tracker or show pages they already have", () =>
	Effect.gen(function* () {
		const home = mountHome();
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByRole("list", { name: "Pages" }));
		fireEvent.click(screen.getByRole("button", { name: "Add tracker" }));
		const dialog = yield* Effect.promise(() => screen.findByRole("dialog"));
		expect(
			within(dialog)
				.getByRole("link", { name: /^Show existing pages/ })
				.getAttribute("href"),
		).toBe("/navigation?section=add");
		fireEvent.click(within(dialog).getByRole("link", { name: /^Create a tracker/ }));
		yield* Effect.promise(() => screen.findByText("New tracker editor"));
	}),
);

it.live("leaves Calendar, which History links to, out of Home pages and the page choice", () =>
	Effect.gen(function* () {
		const calendar = destination("calendar", "Calendar", { href: "/v/k/calendar" });
		const home = mountHome({
			arrangement: () =>
				Effect.succeed({
					...arranged,
					catalog: [...catalog, calendar],
					active: ["seedlings", "calendar", "harvests"],
				}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByRole("list", { name: "Pages" }));
		expect(pageNames()).toEqual(["Seedlings", "Harvests"]);
		fireEvent.click(screen.getByRole("button", { name: "Choose pages" }));
		const group = screen.getByRole("group", { name: "Choose pages" });
		expect(within(group).getAllByRole("checkbox")).toHaveLength(3);
		expect(within(group).queryByRole("checkbox", { name: "Calendar" })).toBeNull();
	}),
);

it.live("keeps the rest of Home usable when one summary fails", () =>
	Effect.gen(function* () {
		const home = mountHome({
			summary: (key, attempt) => {
				if (key === "harvests") {
					return { name: "First beans" };
				}
				return attempt === 1 ? "failed" : { name: "Basil" };
			},
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByText("Couldn't load the latest item."));
		expect(screen.getByRole("link", { name: "First beans" })).toBeTruthy();
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: /^Room temperature/ })),
		);
		const sheet = yield* Effect.promise(() =>
			screen.findByRole("dialog", { name: "Record a reading" }),
		);
		fireEvent.keyDown(sheet, { key: "Escape" });
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()));
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		yield* Effect.promise(() => screen.findByRole("link", { name: "Basil" }));
		expect(home.summaryAttempts.get("seedlings")).toBe(2);
	}),
);

it.live("leaves out a summary whose source is no longer available", () =>
	Effect.gen(function* () {
		const home = mountHome({
			summary: (key) => (key === "seedlings" ? "unavailable" : { name: "First beans" }),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByRole("link", { name: "First beans" }));
		const summaries = screen.getByRole("list", { name: "Latest" });
		yield* Effect.promise(() =>
			waitFor(() => expect(within(summaries).getAllByRole("listitem")).toHaveLength(1)),
		);
		expect(screen.queryByText("Couldn't load the latest item.")).toBeNull();
		expect(pageNames()).toContain("Seedlings");
	}),
);

it.live("keeps shortcuts usable while pages can't load", () =>
	Effect.gen(function* () {
		const connection = { lost: true };
		const home = mountHome({
			arrangement: () =>
				connection.lost
					? Effect.fail(new AuthenticatedApiError({ cause: "Connection lost" }))
					: Effect.succeed(arranged),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByText("Couldn't load your pages."));
		expect(screen.queryByRole("list", { name: "Latest" })).toBeNull();
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: /^Room temperature/ })),
		);
		const sheet = yield* Effect.promise(() =>
			screen.findByRole("dialog", { name: "Record a reading" }),
		);
		fireEvent.keyDown(sheet, { key: "Escape" });
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()));
		connection.lost = false;
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		yield* Effect.promise(() => screen.findByRole("list", { name: "Pages" }));
		expect(pageNames()[0]).toBe("Seedlings");
	}),
);

it.live("offers suggested pages after the person cleared every page", () =>
	Effect.gen(function* () {
		const home = mountHome({
			arrangement: () => Effect.succeed({ ...arranged, active: [], selection: [] }),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByText("No pages yet"));
		expect(screen.getByRole("button", { name: "Add tracker" })).toBeTruthy();
		expect(screen.getByRole("link", { name: /^Import data/ }).getAttribute("href")).toBe(
			"/settings/import-data",
		);
		fireEvent.click(screen.getByRole("button", { name: "Use suggested pages" }));
		yield* Effect.promise(() => waitFor(() => expect(home.selections).toHaveLength(1)));
		expect(home.selections[0].payload).toMatchObject({ selection: null, expectedRevision: 7 });
	}),
);

it.live("offers only new trackers when no pages are suggested", () =>
	Effect.gen(function* () {
		const home = mountHome({
			arrangement: () => Effect.succeed({ ...arranged, active: [], catalog: [] }),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByText("No pages yet"));
		expect(screen.queryByRole("button", { name: "Use suggested pages" })).toBeNull();
		expect(screen.getByRole("button", { name: "Add tracker" })).toBeTruthy();
	}),
);

const choices = () =>
	within(screen.getByRole("group", { name: "Choose pages" })).getAllByRole("checkbox");

it.live("starts from a few chosen pages instead of the suggested ones", () =>
	Effect.gen(function* () {
		let current = arranged;
		const home = mountHome({ arrangement: () => Effect.succeed(current) });
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByText("Suggested from your trackers."));
		fireEvent.click(screen.getByRole("button", { name: "Choose pages" }));
		const group = screen.getByRole("group", { name: "Choose pages" });
		expect(document.activeElement).toBe(group);
		expect(choices().map((choice) => choice.getAttribute("aria-checked"))).toEqual([
			"false",
			"false",
			"false",
		]);
		expect(screen.getByRole("button", { name: "Start empty" })).toBeTruthy();
		fireEvent.click(within(group).getByRole("checkbox", { name: "Harvests" }));
		fireEvent.click(within(group).getByRole("checkbox", { name: "Seedlings" }));
		current = { ...arranged, revision: 8, selection: ["seedlings", "harvests"] };
		fireEvent.click(screen.getByRole("button", { name: "Use 2 pages" }));
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("group")).toBeNull()));
		expect(home.selections.map((request) => request.payload)).toMatchObject([
			{ expectedRevision: 7, selection: ["seedlings", "harvests"] },
		]);
		yield* Effect.promise(() =>
			waitFor(() => expect(screen.queryByRole("button", { name: "Choose pages" })).toBeNull()),
		);
		expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Pages" }));
	}),
);

it.live("keeps the suggested pages when the person changes their mind", () =>
	Effect.gen(function* () {
		const home = mountHome();
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Choose pages" })),
		);
		fireEvent.click(screen.getByRole("checkbox", { name: "Garden" }));
		fireEvent.click(screen.getByRole("button", { name: "Keep suggested" }));
		const choose = yield* Effect.promise(() =>
			screen.findByRole("button", { name: "Choose pages" }),
		);
		yield* Effect.promise(() => waitFor(() => expect(document.activeElement).toBe(choose)));
		expect(pageNames()[0]).toBe("Seedlings");
		expect(home.selections).toHaveLength(0);
		fireEvent.click(choose);
		expect(choices().some((choice) => choice.getAttribute("aria-checked") === "true")).toBe(false);
	}),
);

it.live("retries starting empty with the same submission after a failure", () =>
	Effect.gen(function* () {
		const home = mountHome({
			selected: (attempt) =>
				attempt === 1
					? Effect.fail(new AuthenticatedApiError({ cause: "Connection lost" }))
					: Effect.void,
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Choose pages" })),
		);
		fireEvent.click(screen.getByRole("button", { name: "Start empty" }));
		yield* Effect.promise(() => screen.findByText("Couldn't update Home. Try again."));
		expect(screen.getByRole("group", { name: "Choose pages" })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Start empty" }));
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("group")).toBeNull()));
		const [first, second] = home.selections.map((request) => request.payload);
		expect(first).toMatchObject({ selection: [], expectedRevision: 7 });
		expect(second.idempotencyKey).toBe(first.idempotencyKey);
		expect(screen.queryByText("Couldn't update Home. Try again.")).toBeNull();
	}),
);

it.live("reloads pages when they changed on another device while choosing", () =>
	Effect.gen(function* () {
		let current = arranged;
		const home = mountHome({
			arrangement: () => Effect.succeed(current),
			selected: () =>
				Effect.fail(
					new AuthenticatedApiError({
						cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
					}),
				),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Choose pages" })),
		);
		fireEvent.click(screen.getByRole("checkbox", { name: "Harvests" }));
		current = { ...arranged, revision: 9, active: ["harvests"], selection: ["harvests"] };
		fireEvent.click(screen.getByRole("button", { name: "Use 1 page" }));
		yield* Effect.promise(() => screen.findByText("Home changed on another device."));
		yield* Effect.promise(() => waitFor(() => expect(pageNames()).toEqual(["Harvests"])));
		expect(screen.queryByRole("button", { name: "Choose pages" })).toBeNull();
	}),
);

it.live("shows suggested pages without letting the demo change them", () =>
	Effect.gen(function* () {
		const home = mountHome({ readOnly: true, application: { canUndo: true } });
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const choose = yield* Effect.promise(() =>
			screen.findByRole("button", { name: "Choose pages" }),
		);
		expect(choose.hasAttribute("disabled")).toBe(true);
		expect(screen.getByRole("button", { name: "Customize Home" }).hasAttribute("disabled")).toBe(
			true,
		);
		yield* Effect.promise(() => screen.findByRole("button", { name: /^Room temperature/ }));
		expect(screen.queryByRole("button", { name: /^Undo latest change/ })).toBeNull();
	}),
);

it.live("offers no choice once the person arranged their own pages", () =>
	Effect.gen(function* () {
		const home = mountHome({
			arrangement: () => Effect.succeed({ ...arranged, selection: ["seedlings", "harvests"] }),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByRole("list", { name: "Pages" }));
		expect(screen.queryByRole("button", { name: "Choose pages" })).toBeNull();
		expect(screen.queryByText("Suggested from your trackers.")).toBeNull();
	}),
);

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

it.live("undoes a tracker created before reload and removes its page", () =>
	Effect.gen(function* () {
		const sleep = destination("sleep", "Sleep");
		let current: Arrangement = {
			...arranged,
			catalog: [...catalog, sleep],
			active: ["seedlings", "sleep"],
			selection: ["seedlings", "sleep"],
		};
		const home = mountHome({
			arrangement: () => Effect.succeed(current),
			application: { canUndo: true, undoTracker: { name: "Sleep", kind: "create" } },
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const undo = yield* Effect.promise(() =>
			screen.findByRole("button", { name: /^Undo latest change/ }),
		);
		expect(within(undo).getByText("Created Sleep")).toBeTruthy();
		yield* Effect.promise(() => waitFor(() => expect(pageNames()).toEqual(["Seedlings", "Sleep"])));
		current = { ...arranged, revision: 8, active: ["seedlings"], selection: ["seedlings"] };
		yield* confirmUndo(
			"Sleep will be archived. Its pages leave Home and navigation. Entries stay in your history.",
		);
		yield* Effect.promise(() => screen.findByText("Undid your latest change."));
		expect(home.undone.map(({ payload }) => payload.expectedRevision)).toEqual([7]);
		yield* Effect.promise(() => waitFor(() => expect(pageNames()).toEqual(["Seedlings"])));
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
		yield* Effect.promise(() => screen.findByRole("list", { name: "Pages" }));
		expect(screen.queryByRole("button", { name: /^Undo latest change/ })).toBeNull();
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
		expect(screen.getAllByRole("heading").map((heading) => heading.textContent)[0]).toBe("Pinned");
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

it.live("leaves out the latest section when nothing has been recorded", () =>
	Effect.gen(function* () {
		const home = mountHome();
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => waitFor(() => expect(home.summaryAttempts.size).toBe(2)));
		yield* Effect.promise(() => screen.findByRole("list", { name: "Pages" }));
		expect(screen.queryByRole("heading", { name: "Latest" })).toBeNull();
		expect(screen.queryByText("Nothing here yet")).toBeNull();
	}),
);

it.live("starts a new account with choosing pages and importing", () =>
	Effect.gen(function* () {
		const home = mountHome({ application: { home: [], actions: [] } });
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByRole("button", { name: "Choose pages" }));
		yield* Effect.promise(() =>
			waitFor(() =>
				expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual([
					"Pages",
				]),
			),
		);
		const pages = screen.getByRole("list", { name: "Pages" });
		const importData = screen.getByRole("link", { name: /^Import data/ });
		expect(pages.compareDocumentPosition(importData)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
		expect(importData.parentElement).not.toBe(
			screen.getByRole("link", { name: /^Trackers/ }).parentElement,
		);
		expect(screen.queryByText("No shortcuts yet")).toBeNull();
	}),
);

it.live("offers trackers first and keeps other pages under More pages", () =>
	Effect.gen(function* () {
		const home = mountHome({
			arrangement: () => Effect.succeed({ ...arranged, catalog: [...catalog, movies, books] }),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Choose pages" })),
		);
		expect(choices()).toHaveLength(2);
		expect(screen.getByRole("checkbox", { name: "Movies" })).toBeTruthy();
		expect(screen.queryByRole("checkbox", { name: "Harvests" })).toBeNull();
		fireEvent.click(screen.getByRole("checkbox", { name: "Books" }));
		fireEvent.click(screen.getByRole("button", { name: "More pages" }));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("checkbox", { name: "Harvests" })),
		);
		expect(choices()).toHaveLength(5);
		fireEvent.click(screen.getByRole("button", { name: "Use 2 pages" }));
		yield* Effect.promise(() => waitFor(() => expect(home.selections).toHaveLength(1)));
		expect(home.selections[0].payload.selection).toEqual(["harvests", "books"]);
	}),
);

const homeHeadings = () =>
	screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);

const customize = Effect.fnUntraced(function* () {
	fireEvent.click(
		yield* Effect.promise(() => screen.findByRole("button", { name: "Customize Home" })),
	);
	return yield* Effect.promise(() => screen.findByRole("dialog", { name: "Customize Home" }));
});

for (const pages of [null, []]) {
	it.live(
		`keeps the saved section order when pages are ${pages === null ? "suggested" : "cleared"}`,
		() =>
			Effect.gen(function* () {
				const home = mountHome({
					application: { home: [] },
					arrangement: () =>
						Effect.succeed({
							...arranged,
							layout: {
								pages,
								actions: null,
								mode: "journal",
								summaries: null,
								sections: ["shortcuts", "pages"],
							},
						}),
				});
				yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
				yield* Effect.promise(() =>
					waitFor(() => expect(homeHeadings()).toEqual(["Shortcuts", "Pages"])),
				);
				expect(screen.getByRole("link", { name: /^Import data/ }).parentElement).toBe(
					screen.getByRole("link", { name: /^Trackers/ }).parentElement,
				);
			}),
	);
}

it.live("arranges Home sections, pages and latest items apart from navigation", () =>
	Effect.gen(function* () {
		const home = mountHome({
			summary: (key) => ({ name: `Latest in ${key}` }),
			arrangement: () =>
				Effect.succeed({
					...arranged,
					layout: {
						actions: null,
						mode: "journal",
						summaries: ["harvests", "removed-page"],
						pages: ["overview", "removed-page", "harvests"],
						sections: ["summaries", "pages", "actions", "shortcuts"],
					},
				}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByRole("link", { name: "Latest in harvests" }));
		expect(homeHeadings()).toEqual(["Latest", "Pages", "Shortcuts"]);
		expect(pageNames()).toEqual(["Garden", "Harvests"]);
		expect(screen.queryByRole("button", { name: "Choose pages" })).toBeNull();
		expect([...home.summaryAttempts.keys()]).toEqual(["harvests"]);
	}),
);

it.live("saves rearranged sections and pages while keeping unavailable pages", () =>
	Effect.gen(function* () {
		let current = arranged;
		const home = mountHome({
			arrangement: () => Effect.succeed(current),
			arranged: () =>
				Effect.sync(() => {
					current = { ...current, revision: 8, layout: home.layouts[0].payload.layout };
				}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const dialog = yield* customize();
		expect(
			within(dialog).getByRole("radio", { name: "Journal" }).getAttribute("aria-checked"),
		).toBe("true");
		const save = within(dialog).getByRole("button", { name: "Save" });
		expect(save.hasAttribute("disabled")).toBe(true);
		fireEvent.click(within(dialog).getByRole("button", { name: "Remove Latest" }));
		fireEvent.keyDown(within(dialog).getByRole("button", { name: "Reorder Pages" }), {
			key: "ArrowUp",
		});
		expect(
			within(within(dialog).getByRole("list", { name: "Not on Home" })).getByRole("button", {
				name: "Add Latest",
			}),
		).toBeTruthy();
		expect(within(dialog).queryByRole("heading", { name: "Latest" })).toBeNull();
		fireEvent.click(within(dialog).getByRole("button", { name: "Remove Harvests" }));
		fireEvent.keyDown(within(dialog).getByRole("button", { name: "Reorder Garden" }), {
			key: "ArrowUp",
		});
		fireEvent.click(save);
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()));
		expect(home.layouts.map(({ payload }) => payload)).toMatchObject([
			{
				expectedRevision: 7,
				layout: {
					actions: null,
					mode: "journal",
					summaries: null,
					sections: ["actions", "pages", "shortcuts"],
					pages: ["overview", "removed-page", "seedlings"],
				},
			},
		]);
		yield* Effect.promise(() =>
			waitFor(() => expect(pageNames()).toEqual(["Garden", "Seedlings"])),
		);
		expect(home.selections).toHaveLength(0);
	}),
);

it.live("retries a layout with the same submission and starts over after a conflict", () =>
	Effect.gen(function* () {
		let current = arranged;
		const home = mountHome({
			arrangement: () => Effect.succeed(current),
			arranged: (attempt) => {
				if (attempt === 1) {
					return Effect.fail(new AuthenticatedApiError({ cause: "Connection lost" }));
				}
				if (attempt === 2) {
					current = { ...arranged, revision: 9 };
					return Effect.fail(
						new AuthenticatedApiError({
							cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
						}),
					);
				}
				return Effect.void;
			},
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const dialog = yield* customize();
		fireEvent.click(within(dialog).getByRole("radio", { name: "Focused" }));
		expect(within(dialog).queryByRole("heading", { name: "Pages" })).toBeNull();
		const save = within(dialog).getByRole("button", { name: "Save" });
		fireEvent.click(save);
		yield* Effect.promise(() => within(dialog).findByText("Couldn't update Home. Try again."));
		fireEvent.click(save);
		yield* Effect.promise(() => within(dialog).findByText("Home changed on another device."));
		yield* Effect.promise(() => waitFor(() => expect(save.hasAttribute("disabled")).toBe(false)));
		fireEvent.click(save);
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()));
		const [first, second, third] = home.layouts.map(({ payload }) => payload);
		expect(first).toMatchObject({
			expectedRevision: 7,
			layout: { mode: "focused", sections: ["actions", "shortcuts"] },
		});
		expect(second.idempotencyKey).toBe(first.idempotencyKey);
		expect(third.expectedRevision).toBe(9);
		expect(third.idempotencyKey).not.toBe(first.idempotencyKey);
	}),
);

it.live("keeps an empty Home clear apart from the way to customize it", () =>
	Effect.gen(function* () {
		const home = mountHome({
			arrangement: () =>
				Effect.succeed({
					...arranged,
					layout: { pages: null, sections: [], mode: "empty", actions: null, summaries: null },
				}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByRole("button", { name: "Customize Home" }));
		expect(screen.queryAllByRole("heading", { level: 2 })).toHaveLength(0);
		expect(screen.queryByRole("link", { name: "History" })).toBeNull();
		expect(screen.queryByRole("button", { name: /^Room temperature/ })).toBeNull();
		const dialog = yield* customize();
		expect(within(dialog).queryByRole("heading", { name: "Sections" })).toBeNull();
		fireEvent.click(within(dialog).getByRole("radio", { name: "Journal" }));
		fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
		yield* Effect.promise(() => waitFor(() => expect(home.layouts).toHaveLength(1)));
		expect(home.layouts[0].payload.layout).toEqual({
			pages: null,
			actions: null,
			mode: "journal",
			summaries: null,
			sections: ["actions", "shortcuts", "summaries", "pages"],
		});
	}),
);

it.live("starts focused with what the person records and no other links", () =>
	Effect.gen(function* () {
		const home = mountHome({
			arrangement: () =>
				Effect.succeed({
					...arranged,
					active: ["movies"],
					pinnedActions: ["movies"],
					catalog: [...catalog, movies],
					layout: {
						pages: null,
						actions: null,
						mode: "focused",
						summaries: null,
						sections: ["shortcuts", "actions"],
					},
				}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByRole("link", { name: "Record in Movies" }));
		yield* Effect.promise(() => screen.findByRole("button", { name: /^Room temperature/ }));
		expect(homeHeadings()).toEqual(["Shortcuts", "Pinned"]);
		expect(screen.queryByRole("list", { name: "Pages" })).toBeNull();
		expect(screen.queryByRole("link", { name: "History" })).toBeNull();
		expect(screen.getByRole("button", { name: "Customize Home" })).toBeTruthy();
	}),
);

it.live("orders pinned trackers on Home and keeps hidden pins in place", () =>
	Effect.gen(function* () {
		const home = mountHome({
			arrangement: () =>
				Effect.succeed({
					...arranged,
					active: ["movies", "books"],
					catalog: [...catalog, movies, books],
					pinnedActions: ["movies", "missing", "books"],
				}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const pinned = yield* Effect.promise(() => screen.findByRole("list", { name: "Pinned" }));
		expect(
			within(pinned)
				.getAllByRole("link")
				.map((link) => link.textContent),
		).toEqual(["Movies", "Books"]);
		const dialog = yield* customize();
		const order = within(dialog).getByRole("list", { name: "Pinned" });
		expect(within(order).queryByRole("button", { name: /^Remove/ })).toBeNull();
		fireEvent.keyDown(within(order).getByRole("button", { name: "Reorder Books" }), {
			key: "ArrowUp",
		});
		fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
		yield* Effect.promise(() => waitFor(() => expect(home.layouts).toHaveLength(1)));
		expect(home.layouts[0].payload.layout).toMatchObject({
			pages: null,
			summaries: null,
			actions: ["books", "missing", "movies"],
		});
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

it.live("welcomes a new Personal journal with real ways to start", () =>
	Effect.gen(function* () {
		const home = mountHome({
			personal: true,
			application: { home: [] },
			arrangement: () => Effect.succeed(journaling),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() =>
			screen.findByRole("heading", { name: "What would you like to track?" }),
		);
		const record = screen.getByRole("list", { name: "Record" });
		expect(
			within(record)
				.getAllByRole("link")
				.map((link) => [link.getAttribute("aria-label"), link.getAttribute("href")]),
		).toEqual([
			["Record in Books", "/trackers/books/new"],
			["Record in Movies", "/trackers/movies/new"],
		]);
		expect(screen.getByRole("link", { name: /^Create a tracker/ }).getAttribute("href")).toBe(
			"/trackers/new",
		);
		expect(screen.getByRole("link", { name: /^Import data/ }).getAttribute("href")).toBe(
			"/settings/import-data",
		);
		expect(screen.queryByRole("list", { name: "Pages" })).toBeNull();
		expect(screen.queryByRole("region", { name: "Shortcuts" })).toBeNull();
		const addShortcut = yield* Effect.promise(() =>
			screen.findByRole("button", { name: "Add shortcut" }),
		);
		expect(addShortcut.parentElement).toBe(
			screen.getByRole("button", { name: "Customize Home" }).parentElement,
		);
		expect(screen.queryByRole("link", { name: "Settings" })).toBeNull();
		expect(screen.queryByText("No shortcuts yet")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: /^Choose what you track/ }));
		fireEvent.click(screen.getByRole("checkbox", { name: "Books" }));
		fireEvent.click(screen.getByRole("button", { name: "Use 1 page" }));
		yield* Effect.promise(() => waitFor(() => expect(home.selections).toHaveLength(1)));
		expect(home.selections[0].payload.selection).toEqual(["books"]);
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
		expect(homeHeadings().slice(0, 3)).toEqual(["Recently", "Pinned", "Shortcuts"]);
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
		expect(screen.queryByRole("list", { name: "Pages" })).toBeNull();
		expect(screen.queryByRole("link", { name: /^Create a tracker/ })).toBeNull();
		expect(screen.queryByRole("link", { name: /^Trackers/ })).toBeNull();
		expect(screen.queryByRole("link", { name: /^Import data/ })).toBeNull();
		expect(screen.getByRole("button", { name: "Customize Home" })).toBeTruthy();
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
		expect(screen.getByRole("list", { name: "Record" })).toBeTruthy();
		connection.lost = false;
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		yield* Effect.promise(() => screen.findByRole("heading", { name: "Recently" }));
	}),
);

it.live("keeps a customized Personal Home to its sections without the journal", () =>
	Effect.gen(function* () {
		const home = mountHome({
			personal: true,
			arrangement: () =>
				Effect.succeed({
					...arranged,
					layout: {
						pages: null,
						actions: null,
						mode: "journal",
						summaries: null,
						sections: ["shortcuts", "pages"],
					},
				}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() =>
			waitFor(() => expect(homeHeadings()).toEqual(["Shortcuts", "Pages"])),
		);
		expect(home.journals.count).toBe(0);
		expect(screen.queryByRole("heading", { name: "What would you like to track?" })).toBeNull();
	}),
);
