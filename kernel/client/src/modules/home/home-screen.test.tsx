import { expect } from "bun:test";

import type { ContractRequest } from "@ryot-io/contract/client";
import type { Journal, JournalMoment } from "@ryot-io/contract/modules/applications/history";
import type {
	ApplicationArrangement,
	ApplicationDestination,
	ApplicationHome,
} from "@ryot-io/contract/modules/applications/schemas";
import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { deviceTimeZone, TimeZone } from "@ryot-io/contract/schema/time-zone";
import {
	defaultUserPreferences,
	type UserPreferencesPatch,
} from "@ryot-io/contract/schema/user-preferences";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import type { UserSettingsResult } from "@ryot-io/ryotql-recipes/user-settings";
import { MAX_DOCUMENT_QUERIES } from "@ryot-io/ryotql/paging";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred, Effect, Layer } from "effect";
import { type ComponentProps, type ReactNode, useEffect, useEffectEvent, useState } from "react";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import { type HostedTestQueryRequest, mountHostedTestScreen } from "#/host-screen.test-support";
import { testMessage, testMessageCatalog } from "#/modules/i18n/provider.test-support";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";
import { fakeClientStorageLayer } from "#/persistence/storage.test-layer";

import { HomeScreen } from "./home-screen";
import { HomeLogButton } from "./log-button";

type Application = typeof ApplicationHome.Type;

type Arrangement = typeof ApplicationArrangement.Type;
function HomePage(
	props: Omit<ComponentProps<typeof HomeScreen>, "addingShortcut" | "onAddingShortcutChange">,
) {
	const [addingShortcut, setAddingShortcut] = useState(false);
	return (
		<>
			<HomeLogButton readOnly={props.readOnly} onAddShortcut={() => setAddingShortcut(true)} />
			<HomeScreen
				{...props}
				addingShortcut={addingShortcut}
				onAddingShortcutChange={setAddingShortcut}
			/>
		</>
	);
}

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
		readonly sections?: ReactNode;
		readonly plugins?: PluginClientCatalog;
		readonly application?: Partial<Application>;
		readonly dismissSteps?: () => Effect.Effect<void>;
		readonly updateIntegration?: (id: string) => Effect.Effect<void>;
		readonly journal?: () => Effect.Effect<Journal, AuthenticatedApiError>;
		readonly query?: (request: HostedTestQueryRequest) => Effect.Effect<unknown>;
		readonly arrangement?: () => Effect.Effect<Arrangement, AuthenticatedApiError>;
		readonly savePreferences?: (patch: UserPreferencesPatch) => Effect.Effect<void>;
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
			<HomePage
				compact={false}
				catalog={options.plugins ?? []}
				sections={options.sections ?? null}
				readOnly={options.readOnly === true}
			/>
		</EdgeContext.Provider>,
		{
			routes: { "/trackers/plants/new": <p>New plant entry</p> },
			query: options.query ?? (() => Effect.succeed({ data: {} })),
			catalogs: [testMessageCatalog("Record a reading", "Add a plant", "Add", "Rate it", "Rate")],
			layer: Layer.mergeAll(
				fakeClientStorageLayer(),
				makeAuthenticatedApiStub({
					upgradeReport: {
						list: () =>
							Effect.succeed({
								rows: [],
								nextOffset: null,
								totals: { omitted: 0, pending: 0, attention: 0, transferred: 0 },
							}),
					},
					account: {
						dismissGettingStarted: () => options.dismissSteps?.() ?? Effect.void,
						updatePreferences: (_scope, { payload }) =>
							options.savePreferences?.(payload) ?? Effect.void,
					},
					integrations: {
						update: (_scope, { params, payload }) =>
							(payload.isDisabled === true
								? (options.updateIntegration?.(params.integrationId) ?? Effect.void)
								: Effect.void
							).pipe(Effect.as({ id: params.integrationId })),
					},
					applications: {
						...(options.personal === true
							? {}
							: { appDirectory: () => Effect.succeed({ apps: [garden] }) }),
						get: () => Effect.sync(() => application),
						journal: () =>
							Effect.suspend(() => options.journal?.() ?? Effect.succeed(emptyJournal)),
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
					},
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

const plants = destination("plants", "Plants", {
	kind: "tracker",
	href: "/trackers/plants",
	tracker: { actionHref: "/trackers/plants/new" },
});
const beds = destination("beds", "Beds", {
	kind: "tracker",
	href: "/trackers/beds",
	tracker: { actionHref: "/trackers/beds/new" },
});

it.live("puts pinned trackers first and removes one from Home", () =>
	Effect.gen(function* () {
		let current: Arrangement = {
			...arranged,
			active: ["seedlings", "plants"],
			catalog: [...catalog, plants, beds],
			pinnedActions: ["missing", "beds", "plants"],
		};
		const home = mountHome({
			arrangement: () => Effect.succeed(current),
			unpinned: (attempt) =>
				attempt === 1
					? Effect.fail(new AuthenticatedApiError({ cause: "Connection lost" }))
					: Effect.sync(() => {
							current = { ...current, revision: 8, pinnedActions: ["missing", "beds"] };
						}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const pinned = yield* Effect.promise(() => screen.findByRole("list", { name: "Pinned" }));
		const record = within(pinned).getByRole("link", { name: "Log to Plants" });
		expect(within(pinned).getAllByRole("link")).toEqual([record]);
		expect(record.getAttribute("href")).toBe("/trackers/plants/new");
		const remove = Effect.fnUntraced(function* () {
			fireEvent.click(within(pinned).getByRole("button", { name: "Options for Plants" }));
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
		expect(first).toMatchObject({ key: "plants", pinned: false, expectedRevision: 7 });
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
					active: ["plants"],
					pinnedActions: ["plants"],
					catalog: [...catalog, plants],
				}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("link", { name: "Log to Plants" })),
		);
		yield* Effect.promise(() => screen.findByText("New plant entry"));
	}),
);

const walk: JournalMoment = {
	href: null,
	details: [],
	image: null,
	icon: "list",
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
	active: ["seedlings", "plants", "beds"],
	catalog: [
		...catalog,
		plants,
		destination("beds", "Beds", {
			kind: "tracker",
			href: "/trackers/beds",
			tracker: { suggested: true, actionHref: "/trackers/beds/new" },
		}),
	],
};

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

it.live("puts sections above shortcuts and the note on a phone", () =>
	Effect.gen(function* () {
		const home = mountHome({ personal: true, sections: <p>Loading sections</p> });
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const save = yield* Effect.promise(() => screen.findByRole("button", { name: "Save note" }));
		expect(
			save.compareDocumentPosition(screen.getByText("Loading sections")) &
				Node.DOCUMENT_POSITION_PRECEDING,
		).toBeTruthy();
	}),
);

const gardenPlugin: PluginClientCatalog[number] = {
	packageId,
	sortOrder: 0,
	icon: "folder",
	health: "ready",
	scope: "system",
	isHidden: false,
	dataAllowed: true,
	hasRootRoute: true,
	createRoutes: null,
	assistantStarters: null,
	contentHash: "garden-1",
	activationId: "activation",
	name: testMessage("Plants"),
	pluginId: PluginId.make("garden"),
	installationId: "installation-garden",
	gettingStarted: [
		{
			slug: "rate",
			sortOrder: 20,
			action: testMessage("Rate"),
			title: testMessage("Rate it"),
			completedBy: { kind: "event", schemaSlug: "review" },
			opens: { step: "add", kind: "item", search: { rate: "1" } },
		},
		{
			slug: "add",
			sortOrder: 10,
			action: testMessage("Add"),
			opens: { kind: "trackers" },
			title: testMessage("Add a plant"),
			completedBy: { kind: "entity", schemaSlug: "plant" },
		},
	],
};

const rowsOf = (items: readonly unknown[]) => ({
	items,
	type: "rows",
	pageInfo: { limit: 1, hasMore: false, nextCursor: null },
});

const accountRows = (account: Partial<UserSettingsResult>) =>
	rowsOf([
		{
			image: null,
			id: "user-1",
			name: "Person",
			timeZoneAssumed: false,
			email: "person@example.test",
			gettingStartedDismissed: true,
			preferences: defaultUserPreferences,
			...account,
		},
	]);

function Upcoming(props: { readonly onMount: () => void }) {
	const onMount = useEffectEvent(props.onMount);
	useEffect(() => {
		onMount();
	}, []);
	return <p>Upcoming</p>;
}

it.live("lists the first steps in order until each is done or the list is dismissed", () =>
	Effect.gen(function* () {
		let plant: null | string = null;
		let dismissed = false;
		const mounts: string[] = [];
		const asked = yield* Deferred.make<void>();
		const answered = yield* Deferred.make<void>();
		const home = mountHome({
			personal: true,
			plugins: [gardenPlugin],
			sections: <Upcoming onMount={() => mounts.push("sections")} />,
			dismissSteps: () =>
				Effect.sync(() => {
					dismissed = true;
				}),
			arrangement: () =>
				Effect.succeed({
					...arranged,
					active: ["beds"],
					catalog: [plants, { ...beds, packageId: PluginPackageId.make("test/other") }],
				}),
			query: ({ source }) =>
				Effect.gen(function* () {
					if (source.kind === "inline" && "garden:add" in source.document.queries) {
						yield* Deferred.succeed(asked, undefined);
						yield* Deferred.await(answered);
					}
					return {
						data: {
							import: rowsOf([]),
							"garden:rate": rowsOf([]),
							user: accountRows({ gettingStartedDismissed: dismissed }),
							"garden:add": rowsOf(plant === null ? [] : [{ itemId: plant }]),
						},
					};
				}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Deferred.await(asked);
		yield* Effect.promise(() => screen.findByRole("status", { name: "Loading Home…" }));
		yield* Deferred.succeed(answered, undefined);
		const list = within(
			yield* Effect.promise(() => screen.findByRole("region", { name: "Get started" })),
		);
		expect(list.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
			"Add a plantAdd",
			"Rate it",
			"Bring your history from another appImport",
		]);
		expect(screen.queryByText("What would you like to track?")).toBeNull();
		expect(mounts).toEqual([]);

		fireEvent.click(list.getByRole("button", { name: "Add" }));
		const log = within(
			yield* Effect.promise(() => screen.findByRole("dialog", { name: "Add a plant" })),
		);
		expect(log.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
			"/trackers/plants/new",
		]);
		fireEvent.click(log.getByRole("button", { name: "Close" }));

		plant = "plant-1";
		yield* Effect.promise(() => home.view.router.navigate({ href: "/trackers/plants/new" }));
		yield* Effect.promise(() => screen.findByText("New plant entry"));
		yield* Effect.promise(() => home.view.router.navigate({ href: "/" }));
		const rate = yield* Effect.promise(() => screen.findByRole("link", { name: "Rate" }));
		expect(rate.getAttribute("href")).toBe("/e/plant-1?rate=1");
		expect(screen.getByText("Add a plant").textContent).toBe("Add a plant Done");
		expect(screen.getByText("Upcoming")).toBeDefined();

		fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
		yield* Effect.promise(() =>
			waitFor(() => expect(screen.queryByRole("region", { name: "Get started" })).toBeNull()),
		);
		expect(dismissed).toBe(true);
	}),
);

it.live("lists more first steps than one request can ask about", () =>
	Effect.gen(function* () {
		const slugs = Array.from({ length: MAX_DOCUMENT_QUERIES + 2 }, (_, index) => `step-${index}`);
		const home = mountHome({
			personal: true,
			plugins: [
				{
					...gardenPlugin,
					gettingStarted: slugs.map((slug, sortOrder) => ({
						slug,
						sortOrder,
						action: testMessage("Add"),
						opens: { kind: "trackers" as const },
						completedBy: { schemaSlug: "plant", kind: "entity" as const },
						title: testMessage(slug === "step-11" ? "Rate it" : "Add a plant"),
					})),
				},
			],
			query: ({ source }) => {
				const asked = source.kind === "inline" ? Object.keys(source.document.queries) : [];
				return asked.length > MAX_DOCUMENT_QUERIES
					? Effect.die("too many queries in one document")
					: Effect.succeed({
							data: {
								...Object.fromEntries(
									asked.map((key) => [
										key,
										rowsOf(key === "garden:step-11" || key === "import" ? [] : [{ itemId: key }]),
									]),
								),
								user: accountRows({ gettingStartedDismissed: false }),
							},
						});
			},
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const list = within(
			yield* Effect.promise(() => screen.findByRole("region", { name: "Get started" })),
		);
		expect(list.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
			...slugs.slice(1).map(() => "Add a plant Done"),
			"Rate itAdd",
			"Bring your history from another appImport",
		]);
	}),
);

it.live("asks about the time zone while Home is still loading", () =>
	Effect.gen(function* () {
		const home = mountHome({
			personal: true,
			journal: () => Effect.never,
			savePreferences: () => Effect.void,
			query: () =>
				Effect.succeed({
					data: {
						user: accountRows({
							timeZoneAssumed: true,
							preferences: {
								...defaultUserPreferences,
								reportingTimeZone: TimeZone.make("Pacific/Kiritimati"),
							},
						}),
					},
				}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByText(`Use ${deviceTimeZone()} for your dates?`));
		expect(screen.getByRole("status", { name: "Loading Home…" })).toBeTruthy();
	}),
);

it.live.each(["Use", "Keep"])("%s settles the zone an upgraded account was given", (choice) =>
	Effect.gen(function* () {
		const given = TimeZone.make("Pacific/Kiritimati");
		const saved: UserPreferencesPatch[] = [];
		const home = mountHome({
			personal: true,
			savePreferences: (patch) =>
				Effect.sync(() => {
					saved.push(patch);
				}),
			query: () =>
				Effect.sync(() => ({
					data: {
						user: accountRows({
							timeZoneAssumed: saved.length === 0,
							preferences: { ...defaultUserPreferences, reportingTimeZone: given },
						}),
					},
				})),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const zone = choice === "Use" ? deviceTimeZone() : given;
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: `${choice} ${zone}` })),
		);
		yield* Effect.promise(() =>
			waitFor(() =>
				expect(screen.queryByText(`Use ${deviceTimeZone()} for your dates?`)).toBeNull(),
			),
		);
		expect(saved).toEqual([{ reportingTimeZone: zone }]);
	}),
);

it.live("says an integration was paused until someone leaves it paused", () =>
	Effect.gen(function* () {
		const kept: string[] = [];
		const integrations = () => ({
			type: "rows" as const,
			pageInfo: { limit: 20, hasMore: false, nextCursor: null },
			items:
				kept.length > 0
					? []
					: [
							{
								name: null,
								id: "integration-1",
								pluginId: "test/climate",
								provider: "weather-station",
								providerName: testMessage("Record a reading"),
							},
						],
		});
		const home = mountHome({
			personal: true,
			query: () => Effect.sync(() => ({ data: { integrations: integrations() } })),
			updateIntegration: (id) =>
				Effect.sync(() => {
					kept.push(id);
				}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const title = "Record a reading is paused because it kept failing";
		yield* Effect.promise(() => screen.findByText(title));
		expect(screen.getByRole("link", { name: "Fix" }).getAttribute("href")).toBe(
			"/settings/integrations/integration-1",
		);
		fireEvent.click(screen.getByRole("button", { name: "Keep paused" }));
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByText(title)).toBeNull()));
		expect(kept).toEqual(["integration-1"]);
	}),
);
