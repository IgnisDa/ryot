import { describe, expect } from "bun:test";

import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";
import type { PluginExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import type { SavedViewDisplayValue } from "@ryot-io/contract/modules/saved-views/schemas";
import {
	EntitySchemaSlug,
	PluginId,
	PluginPackageId,
	SavedViewId,
} from "@ryot-io/contract/schema/brands";
import { testFormatters, testKernelText } from "@ryot-io/kernel-messages/testing";
import { testCatalog } from "@ryot-io/plugin-client-sdk/testing";
import { displayValueText } from "@ryot-io/plugin-ui-sdk/table";
import { ascending, column, document, field, rows, table } from "@ryot-io/ryotql";
import { librarySearchQuery } from "@ryot-io/ryotql-recipes/library-search";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import type { SavedViewRecord } from "@ryot-io/ryotql-recipes/saved-view-records";
import type { LibrarySearchHit, LibrarySearchResult } from "@ryot-io/ryotql-recipes/saved-views";
import { parameters } from "@ryot-io/ryotql/authoring";
import { arrayContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Fiber, Result } from "effect";
import { TestClock } from "effect/testing";

import {
	activeDestinations,
	ALL_FILTER,
	commandResults,
	COMMIT_BUDGET_MS,
	destinationOptions,
	everyDestination,
	filterOptions,
	type LibraryCommit,
	type LibraryView,
	libraryViews,
	PAGES_FILTER,
	type RecordMatch,
	RECORDS_FILTER,
	runLibrarySearch,
	scopeCoverage,
	SEARCH_DEBOUNCE_MS,
	withinScope,
} from "#/modules/command-center/model";
import { testTranslate } from "#/modules/i18n/provider.test-support";

const displayValue = (value: SavedViewDisplayValue) =>
	displayValueText(testKernelText, testFormatters, value);

const entity = table("entity", "entity");

const search = parameters({
	fields: {
		search: {
			type: "string",
			label: "Search",
			description: "Item search",
			validation: { required: true },
		},
	},
});
const source = rows(entity, {
	limit: 40,
	orderBy: [ascending(column(entity, "createdAt"))],
	fields: [field("nameAlias", column(entity, "name"))],
});
const dataSources = {
	...document({
		selection: source,
		librarySearch: librarySearchQuery({
			source,
			entity,
			search: search.value("search"),
			searchExpressions: [column(entity, "name")],
		}).document,
	}),
	parameters: search.schema,
};
const libraryTransport =
	<Failure>(read: () => Effect.Effect<LibrarySearchResult, Failure>) =>
	(request: PluginExecutionRequest) =>
		read().pipe(
			Effect.map((result) =>
				request.source.kind === "savedView" && request.source.query === "librarySearchCount"
					? {
							data: { librarySearchCount: { type: "aggregate", items: [{ count: result.total }] } },
						}
					: {
							data: {
								librarySearch: {
									type: "rows",
									items: result.hits.map((item) => ({
										...item,
										subtitle: item.subtitle?.value ?? null,
									})),
								},
							},
						},
			),
		);

const settings = {
	pageSize: 20,
	addAction: null,
	tableColumns: null,
	defaultLayout: "grid",
	sourceName: "selection",
	layouts: ["grid", "list"],
	controls: { search: "search" },
	summary: { image: null, subtitle: null },
	subject: {
		entityAlias: "entity",
		schemas: [{ owner: { kind: "kernel" }, slug: EntitySchemaSlug.make("item") }],
	},
} as const;

const providerAction = {
	type: "provider-search",
	schema: { owner: { kind: "kernel" }, slug: EntitySchemaSlug.make("item") },
	library: { entryEvent: null, librarySchemaSlug: "library", relationshipSlug: "in-library" },
} as const;

const record = (
	id: string,
	overrides: Partial<SavedViewRecord> & { readonly settings?: SavedViewRecord["settings"] } = {},
): SavedViewRecord => ({
	slug: id,
	settings,
	dataSources,
	icon: "list",
	sortOrder: 0,
	isHidden: false,
	packageId: null,
	createdAt: null,
	updatedAt: null,
	isBuiltin: false,
	name: `View ${id}`,
	id: SavedViewId.make(id),
	renderer: { kind: "kernel", name: "entity-browser" },
	reference: { kind: "custom", savedViewId: SavedViewId.make(id) },
	...overrides,
});

const t = testTranslate([testCatalog("plugin-1", { "plugin.name": "Fixture" })]);

const catalog: PluginClientCatalog = [
	{
		sortOrder: 0,
		icon: "puzzle",
		scope: "system",
		health: "ready",
		isHidden: false,
		homeSavedView: null,
		contentHash: "hash",
		hasRootRoute: false,
		clientEntities: null,
		assistantStarters: null,
		installationId: "installation-1",
		pluginId: PluginId.make("plugin-1"),
		packageId: PluginPackageId.make("test/plugin-1"),
		name: { key: "plugin.name", namespace: "plugin-1" },
	},
	{
		sortOrder: 1,
		icon: "puzzle",
		isHidden: true,
		scope: "system",
		health: "ready",
		homeSavedView: null,
		contentHash: "hash",
		hasRootRoute: false,
		clientEntities: null,
		assistantStarters: null,
		installationId: "installation-2",
		pluginId: PluginId.make("plugin-2"),
		packageId: PluginPackageId.make("test/plugin-2"),
		name: { key: "plugin.name", namespace: "plugin-2" },
	},
];

const destination = (
	key: string,
	overrides: Partial<ApplicationDestination> = {},
): ApplicationDestination => ({
	key,
	slug: key,
	name: key,
	search: [],
	icon: "list",
	kind: "view",
	summary: false,
	packageId: null,
	href: `/v/k/${key}`,
	installationId: null,
	...overrides,
});

const destinationCatalog: readonly ApplicationDestination[] = [
	destination("queue", { name: "Queue" }),
	destination("favorites", {
		href: "/e/col-1",
		icon: "layers-3",
		name: "Favorites",
		kind: "collection",
		search: ["collection"],
	}),
	destination("fixture", {
		name: "Fixture",
		kind: "overview",
		search: ["pokemon"],
		href: "/p/test/plugin-1",
		installationId: "installation-1",
		packageId: PluginPackageId.make("test/plugin-1"),
	}),
	destination("view-a", { name: "View a", href: "/v/c/a" }),
	destination("items", { name: "Items", search: ["item"] }),
];

const arrangement = (active: readonly string[], selection: null | readonly string[] = null) => ({
	active,
	selection,
	revision: 1,
	canUndo: false,
	catalog: destinationCatalog,
	applicationId: "application-1",
});

const scopeSources = { plugins: catalog, destinations: destinationCatalog };

const hit = (name: string, rank = 2, extra: Partial<LibrarySearchHit> = {}): LibrarySearchHit => ({
	rank,
	name,
	image: null,
	subtitle: null,
	entityId: `id-${name}`,
	...extra,
});

const searchResult = (...hits: readonly LibrarySearchHit[]): LibrarySearchResult => ({
	hits,
	total: hits.length,
});

const views = (): readonly LibraryView[] =>
	libraryViews([record("a"), record("b")], t, scopeSources);

const adders = (): readonly LibraryView[] =>
	libraryViews(
		[
			record("tasks", { settings: { ...settings, addAction: providerAction } }),
			record("journals"),
			record("items", { settings: { ...settings, addAction: providerAction } }),
		],
		t,
		scopeSources,
	);

const commitOf = (
	query: string,
	outcomes: readonly (readonly [undefined | LibraryView, "failed" | LibrarySearchResult])[],
	records: "failed" | readonly RecordMatch[] = [],
): LibraryCommit => ({
	query,
	complete: true,
	records: records === "failed" ? Result.fail("failed") : Result.succeed(records),
	outcomes: outcomes.flatMap(([view, outcome]) =>
		view === undefined
			? []
			: [{ view, outcome: outcome === "failed" ? Result.fail("failed") : Result.succeed(outcome) }],
	),
});

const groupLabels = (commit: LibraryCommit, filter = ALL_FILTER) =>
	commandResults({ t, commit, filter, displayValue, destinations: [] }).groups.map(
		({ heading, options }) => [heading, options.map(({ label }) => label)],
	);

const labelsOf = (options: readonly { readonly label: string }[]) =>
	options.map(({ label }) => label);

const pokemonSubject = {
	entityAlias: "entity",
	schemas: [
		{
			slug: EntitySchemaSlug.make("pokemon"),
			owner: { kind: "plugin", pluginId: PluginId.make("plugin-1") },
		},
	],
} as const;

describe("command center destinations", () => {
	it("follows the active order, skips unavailable places, then adds kernel pages", () => {
		const options = destinationOptions({
			t,
			destinations: activeDestinations(arrangement(["fixture", "gone", "queue"], ["fixture"])),
		});
		const labels = labelsOf(options);

		expect(labels.slice(0, 4)).toEqual(["Fixture", "Queue", "History", "Ryo conversations"]);
		expect(options[2]).toMatchObject({ scope: null, href: "/history" });
		expect(labels).toEqual<unknown>(
			arrayContaining(["Settings", "Preferences", "Backups", "Edit navigation"]),
		);
		expect(labels).not.toContain("Favorites");
		expect(options[0]).toMatchObject({ href: "/p/test/plugin-1", scope: ["destination:fixture"] });
		expect(options.find(({ label }) => label === "Settings")?.scope).toBeNull();
	});

	it("uses resolved defaults and leaves an explicit empty selection with kernel pages only", () => {
		const defaults = activeDestinations(arrangement(["queue", "favorites"]));
		const empty = destinationOptions({ t, destinations: activeDestinations(arrangement([], [])) });

		expect(defaults.map(({ key }) => key)).toEqual(["queue", "favorites"]);
		expect(empty.every(({ scope }) => scope === null)).toBe(true);
		expect(labelsOf(empty)).toContain("Settings");
	});

	it("widens to every place with the active ones first", () => {
		expect(everyDestination(arrangement(["items", "queue"])).map(({ key }) => key)).toEqual([
			"items",
			"queue",
			"favorites",
			"fixture",
			"view-a",
		]);
	});

	it("matches case-insensitively by substring", () => {
		const options = destinationOptions({
			t,
			destinations: activeDestinations(arrangement(["queue"])),
		});

		expect(labelsOf(filterOptions(options, "  BACK"))).toEqual(["Backups"]);
		expect(filterOptions(options, "")).toHaveLength(options.length);
		expect(filterOptions(options, "zzzz")).toEqual([]);
	});
});

describe("command center library views", () => {
	it("keeps searchable entity browsers with valid settings, including hidden ones", () => {
		const found = libraryViews(
			[
				record("keep"),
				record("hidden", { isHidden: true }),
				record("table", { renderer: { kind: "kernel", name: "results-table" } }),
				record("no-sources", { dataSources: null }),
				record("no-search", { settings: { ...settings, controls: {} } }),
				record("broken", { settings: { nope: true } }),
			],
			t,
			scopeSources,
		);

		expect(found.map(({ id }) => id)).toEqual(["keep", "hidden"]);
		expect(found[0]?.href).toBe("/v/c/keep");
	});

	it("scopes a view by its own place, otherwise by every schema it browses", () => {
		const found = libraryViews(
			[
				record("a"),
				record("b"),
				record("pokedex", { settings: { ...settings, subject: pokemonSubject } }),
				record("mixed", {
					settings: {
						...settings,
						subject: {
							...pokemonSubject,
							schemas: [...pokemonSubject.schemas, ...settings.subject.schemas],
						},
					},
				}),
				record("orphan", {
					settings: {
						...settings,
						subject: {
							...pokemonSubject,
							schemas: [
								{
									...pokemonSubject.schemas[0],
									owner: { kind: "plugin", pluginId: PluginId.make("plugin-9") },
								},
							],
						},
					},
				}),
			],
			t,
			scopeSources,
		);
		const searched = (active: readonly string[]) => {
			const coverage = scopeCoverage(activeDestinations(arrangement(active)));
			return found.filter(({ scope }) => withinScope(scope, coverage)).map(({ id }) => id);
		};

		expect(found.find(({ id }) => id === "a")?.scope).toEqual(["destination:view-a"]);
		expect(searched(["view-a", "fixture"])).toEqual(["a", "pokedex"]);
		expect(searched(["fixture", "items"])).toEqual(["b", "pokedex", "mixed"]);
		expect(searched(["queue", "favorites"])).toEqual([]);
		expect(searched([])).toEqual([]);
	});
});

describe("command center library search", () => {
	it.effect(
		"waits for the debounce, then commits every settled view at once",
		() =>
			Effect.gen(function* () {
				let queries = 0;
				const commits: LibraryCommit[] = [];
				const fiber = yield* Effect.forkChild(
					runLibrarySearch({
						query: "du",
						views: views(),
						searchRecords: Effect.succeed([]),
						onCommit: (commit) => commits.push(commit),
						execute: libraryTransport(() =>
							Effect.sync(() => {
								queries += 1;
								return searchResult(hit("Dusk"));
							}),
						),
					}),
				);

				yield* TestClock.adjust(SEARCH_DEBOUNCE_MS - 1);
				expect(queries).toBe(0);
				yield* TestClock.adjust(1);
				yield* Fiber.join(fiber);

				expect(queries).toBe(4);
				expect(commits.map(({ complete, outcomes }) => [complete, outcomes.length])).toEqual([
					[true, 2],
				]);
			}),
		testTimeout,
	);

	it.effect(
		"commits settled views at the budget and appends late views below them",
		() =>
			Effect.gen(function* () {
				let calls = 0;
				const commits: LibraryCommit[] = [];
				const fiber = yield* Effect.forkChild(
					runLibrarySearch({
						query: "du",
						views: views(),
						searchRecords: Effect.succeed([]),
						onCommit: (commit) => commits.push(commit),
						execute: libraryTransport(() => {
							calls += 1;
							return calls === 1
								? Effect.sleep(COMMIT_BUDGET_MS * 2).pipe(Effect.as(searchResult(hit("Late"))))
								: Effect.succeed(searchResult(hit("Early")));
						}),
					}),
				);

				yield* TestClock.adjust(SEARCH_DEBOUNCE_MS + COMMIT_BUDGET_MS - 1);
				expect(commits).toEqual([]);
				yield* TestClock.adjust(1);
				expect(
					commits.map(({ complete, outcomes }) => [complete, outcomes.map(({ view }) => view.id)]),
				).toEqual([[false, ["b"]]]);
				yield* TestClock.adjust(COMMIT_BUDGET_MS);
				yield* Fiber.join(fiber);

				expect(commits.at(-1)?.complete).toBe(true);
				expect(commits.at(-1)?.outcomes.map(({ view }) => view.id)).toEqual(["b", "a"]);
			}),
		testTimeout,
	);

	it.effect(
		"cancels a superseded search before it queries",
		() =>
			Effect.gen(function* () {
				let queries = 0;
				const stale = yield* Effect.forkChild(
					runLibrarySearch({
						query: "d",
						views: views(),
						onCommit: () => undefined,
						searchRecords: Effect.succeed([]),
						execute: libraryTransport(() =>
							Effect.sync(() => {
								queries += 1;
								return searchResult();
							}),
						),
					}),
				);
				yield* TestClock.adjust(SEARCH_DEBOUNCE_MS - 1);
				yield* Fiber.interrupt(stale);
				yield* TestClock.adjust(SEARCH_DEBOUNCE_MS * 2);

				expect(queries).toBe(0);
			}),
		testTimeout,
	);

	it.effect(
		"interrupts in-flight queries when the search is superseded",
		() =>
			Effect.gen(function* () {
				let interrupted = 0;
				const fiber = yield* Effect.forkChild(
					runLibrarySearch({
						query: "d",
						views: views(),
						onCommit: () => undefined,
						searchRecords: Effect.succeed([]),
						execute: libraryTransport(() =>
							Effect.never.pipe(
								Effect.onInterrupt(() =>
									Effect.sync(() => {
										interrupted += 1;
									}),
								),
							),
						),
					}),
				);
				yield* TestClock.adjust(SEARCH_DEBOUNCE_MS);
				yield* Effect.yieldNow;
				yield* Fiber.interrupt(fiber);

				expect(interrupted).toBe(4);
			}),
		testTimeout,
	);

	it.effect(
		"reports a failing view without affecting the others",
		() =>
			Effect.gen(function* () {
				let calls = 0;
				const commits: LibraryCommit[] = [];
				const fiber = yield* Effect.forkChild(
					runLibrarySearch({
						query: "d",
						views: views(),
						searchRecords: Effect.succeed([]),
						onCommit: (commit) => commits.push(commit),
						execute: libraryTransport(() => {
							calls += 1;
							return calls === 1 ? Effect.fail("boom") : Effect.succeed(searchResult(hit("ok")));
						}),
					}),
				);
				yield* TestClock.adjust(SEARCH_DEBOUNCE_MS);
				yield* Fiber.join(fiber);

				expect(commits.at(-1)?.outcomes.map(({ outcome }) => Result.isFailure(outcome))).toEqual([
					true,
					false,
				]);
			}),
		testTimeout,
	);
});

describe("command center record search", () => {
	it.effect(
		"stays incomplete until late tracker records settle, then commits them",
		() =>
			Effect.gen(function* () {
				const commits: LibraryCommit[] = [];
				const fiber = yield* Effect.forkChild(
					runLibrarySearch({
						query: "du",
						views: views(),
						onCommit: (commit) => commits.push(commit),
						execute: libraryTransport(() => Effect.succeed(searchResult())),
						searchRecords: Effect.sleep(COMMIT_BUDGET_MS * 2).pipe(
							Effect.andThen(Effect.fail("boom")),
						),
					}),
				);
				yield* TestClock.adjust(SEARCH_DEBOUNCE_MS + COMMIT_BUDGET_MS);
				expect(commits.map(({ records, complete }) => [complete, records])).toEqual([
					[false, undefined],
				]);
				yield* TestClock.adjust(COMMIT_BUDGET_MS);
				yield* Fiber.join(fiber);

				expect(commits.at(-1)?.complete).toBe(true);
				expect(commits.at(-1)?.records).toEqual(Result.fail("failed"));
			}),
		testTimeout,
	);
});

describe("command center results", () => {
	it("ranks top results by match quality, then exact name, then view order", () => {
		const [tasks, journals, items] = adders();
		const commit = commitOf("dark", [
			[tasks, searchResult(hit("Fix dark theme", 1), hit("Dark", 0))],
			[journals, searchResult(hit("Darkness", 0), hit("Notes after dark", 1))],
			[items, searchResult(hit("Dark chocolate", 0), hit("Darkroom kit", 2))],
		]);

		expect(groupLabels(commit)).toEqual([
			["Top results", ["Dark", "Darkness", "Dark chocolate", "Fix dark theme", "Notes after dark"]],
			["Actions", ['Find "dark" to add']],
		]);
	});

	it("offers one filter per view with matches plus pages, falling back to all", () => {
		const [tasks, journals] = adders();
		const commit = commitOf("dark", [
			[tasks, searchResult(hit("Dark"))],
			[journals, searchResult()],
		]);
		const destinations = destinationOptions({ t, destinations: [] });
		const results = commandResults({
			t,
			displayValue,
			destinations,
			filter: "gone",
			commit: { ...commit, query: "navigation" },
		});

		expect(results.filter).toBe(ALL_FILTER);
		expect(results.filters.map(({ key, count }) => [key, count])).toEqual([
			[ALL_FILTER, undefined],
			["tasks", 1],
			[PAGES_FILTER, 1],
		]);
		expect(
			commandResults({
				t,
				displayValue,
				destinations,
				filter: PAGES_FILTER,
				commit: { ...commit, query: "navigation" },
			}).groups.map(({ options }) => options.map(({ label }) => label)),
		).toEqual([["Edit navigation"]]);
	});

	it("scopes results and the provider action to the chosen view", () => {
		const [tasks, journals] = adders();
		const commit = commitOf("dark", [
			[tasks, searchResult(hit("Dark"), hit("Dark roast"))],
			[journals, searchResult(hit("Darkness"))],
		]);

		expect(groupLabels(commit, "tasks")).toEqual([
			["View tasks", ["Dark", "Dark roast"]],
			["Actions", ['Find "dark" to add']],
		]);
		expect(groupLabels(commit, "journals")).toEqual([["View journals", ["Darkness"]]]);
	});

	it("targets the provider action at the top hit's view and flags empty searches", () => {
		const [tasks, journals, items] = adders();
		const withHit = commandResults({
			t,
			displayValue,
			destinations: [],
			filter: ALL_FILTER,
			commit: commitOf("dusk", [
				[tasks, searchResult()],
				[journals, searchResult()],
				[items, searchResult(hit("Dusk", 0))],
			]),
		});
		const nothing = commandResults({
			t,
			displayValue,
			destinations: [],
			filter: ALL_FILTER,
			commit: commitOf("zzz", [
				[tasks, searchResult()],
				[journals, "failed"],
			]),
		});

		expect(withHit.groups.at(-1)?.options[0]?.href).toBe("/v/c/items?q=dusk&add=true");
		expect(withHit.empty).toBe(false);
		expect(nothing.empty).toBe(true);
		expect(nothing.failed).toEqual(["View journals"]);
		expect(nothing.groups.map(({ options }) => options[0]?.description)).toEqual(["View tasks"]);
	});

	it("describes hits with their subtitle and shows art only for views that declare an image", () => {
		const [plain] = adders();
		const [pictured] = libraryViews(
			[
				record("pictured", {
					settings: { ...settings, summary: { image: "cover", subtitle: null } },
				}),
			],
			t,
			scopeSources,
		);
		const cover = { type: "remote", url: "https://example.com/dark.jpg" } as const;
		const subtitle = { value: 2017, displayKind: "year" } as const;
		const [option] =
			commandResults({
				t,
				displayValue,
				destinations: [],
				filter: ALL_FILTER,
				commit: commitOf("dark", [
					[pictured, searchResult(hit("Dark", 0, { subtitle, image: cover }))],
					[plain, searchResult(hit("Darker", 2))],
				]),
			}).groups[0]?.options ?? [];

		expect(option).toMatchObject({
			href: "/e/id-Dark",
			description: "2017",
			tag: "View pictured",
			art: { image: cover },
		});
		expect(
			commandResults({
				t,
				displayValue,
				destinations: [],
				filter: ALL_FILTER,
				commit: commitOf("dark", [[plain, searchResult(hit("Darker", 2))]]),
			}).groups[0]?.options[0]?.art,
		).toBeUndefined();
	});

	it("offers the provider of a matching page, never an unrelated one", () => {
		const [tasks, journals, items] = adders();
		const page = {
			scope: null,
			icon: "list",
			label: "Items",
			group: "Go to",
			href: "/v/c/items",
			id: "destination:items",
		};
		const empty = (query: string) =>
			commitOf(query, [
				[tasks, searchResult()],
				[journals, searchResult()],
				[items, searchResult()],
			]);
		const actions = (query: string) =>
			commandResults({
				t,
				displayValue,
				filter: ALL_FILTER,
				destinations: [page],
				commit: empty(query),
			}).groups.find(({ key }) => key === "actions")?.options;

		expect(actions("item")?.map(({ href }) => href)).toEqual(["/v/c/items?q=item&add=true"]);
		expect(actions("movies")).toBeUndefined();
	});

	it("lists tracker records that open the matching item or entry", () => {
		const records: readonly RecordMatch[] = [
			{
				excerpt: "",
				itemId: "i-1",
				entryId: null,
				occurredAt: null,
				itemName: "Fern",
				trackerId: "garden",
				trackerName: "Garden",
			},
			{
				itemId: "i-2",
				entryId: "e-9",
				itemName: "Basil",
				trackerId: "garden",
				trackerName: "Garden",
				excerpt: "Fern cuttings",
				occurredAt: "2026-01-02T00:00:00.000Z",
			},
		];
		const commit = commitOf("fern", [], records);
		const all = commandResults({ t, commit, displayValue, destinations: [], filter: ALL_FILTER });
		const scoped = commandResults({
			t,
			commit,
			displayValue,
			destinations: [],
			filter: RECORDS_FILTER,
		});

		expect(all.empty).toBe(false);
		expect(all.filters.map(({ key, count }) => [key, count])).toEqual([
			[ALL_FILTER, undefined],
			[RECORDS_FILTER, 2],
		]);
		expect(scoped.groups[0]?.options).toMatchObject([
			{ label: "Fern", tag: "Garden", description: undefined, href: "/trackers/garden?item=i-1" },
			{ label: "Basil", description: "Fern cuttings", href: "/trackers/garden?entry=e-9" },
		]);
		expect(
			commandResults({
				t,
				displayValue,
				destinations: [],
				filter: ALL_FILTER,
				commit: commitOf("fern", [], "failed"),
			}),
		).toMatchObject({ empty: true, failed: ["your trackers"] });
	});
});
