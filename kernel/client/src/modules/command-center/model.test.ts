import { describe, expect } from "bun:test";

import type { SavedViewDisplayValue } from "@ryot-io/contract/modules/saved-views/schemas";
import { EntitySchemaSlug, PluginId } from "@ryot-io/contract/schema/brands";
import { testFormatters, testKernelText } from "@ryot-io/kernel-messages/testing";
import { displayValueText } from "@ryot-io/plugin-ui-sdk/table";
import type { LibrarySearchResult } from "@ryot-io/ryotql-recipes/saved-views";
import { arrayContaining } from "@ryot-io/testing/matchers";
import { it } from "@voila.dev/effect-bun-test";
import { Result } from "effect";

import {
	activeDestinations,
	ALL_FILTER,
	commandResults,
	destinationOptions,
	idleGroups,
	PAGES_FILTER,
	RECORDS_FILTER,
	scopeCoverage,
	withinScope,
} from "#/modules/command-center/model";
import {
	destinationCatalog,
	hit,
	record,
	scopeSources,
	searchResult,
	settings,
	t,
} from "#/modules/library-search/fixtures.test-support";
import type { LibraryCommit, RecordMatch } from "#/modules/library-search/search";
import { type LibraryView, libraryViews } from "#/modules/library-search/views";

const displayValue = (value: SavedViewDisplayValue) =>
	displayValueText(testKernelText, testFormatters, value);

const arrangement = (active: readonly string[], selection: null | readonly string[] = null) => ({
	active,
	selection,
	revision: 1,
	catalog: destinationCatalog,
	applicationId: "application-1",
});

const resultViews = () =>
	libraryViews([record("tasks"), record("journals"), record("items")], t, scopeSources);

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

		expect(labels.slice(0, 3)).toEqual(["Fixture", "Queue", "Ryo conversations"]);
		expect(labels).toEqual<unknown>(
			arrayContaining(["Settings", "Preferences", "Backups", "Edit navigation"]),
		);
		expect(labels).not.toContain("Favorites");
		expect(options[0]).toMatchObject({ href: "/p/test/plugin-1", scope: ["destination:fixture"] });
		expect(options.find(({ label }) => label === "Settings")?.scope).toBeNull();
	});
});

const idleOption = (id: string, href: string) => ({
	id,
	href,
	label: id,
	scope: null,
	icon: "file",
	group: "Group",
});

describe("what search opens on", () => {
	const log = [idleOption("log", "/plants/new")];
	const destinations = [idleOption("page", "/plants")];
	const shown = (input: Partial<Parameters<typeof idleGroups>[0]>) =>
		idleGroups({ t, log, logged: [], recents: [], destinations, ...input }).map(
			({ key, options }) => [key, options.map(({ id }) => id)],
		);

	it("lists a title once when it was both opened and logged", () => {
		expect(
			shown({
				recents: [idleOption("opened", "/e/dark")],
				logged: [idleOption("same", "/e/dark"), idleOption("logged", "/e/fern")],
			}),
		).toEqual([
			["recents", ["opened"]],
			["logged", ["logged"]],
			["log", ["log"]],
		]);
	});

	it("lists every page until there is something to go back to", () => {
		expect(shown({})).toEqual([
			["log", ["log"]],
			["go-to", ["page"]],
		]);
	});
});

describe("command center library views", () => {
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

describe("command center results", () => {
	it("ranks top results by match quality, then exact name, then view order", () => {
		const [tasks, journals, items] = resultViews();
		const commit = commitOf("dark", [
			[tasks, searchResult(hit("Fix dark theme", 1), hit("Dark", 0))],
			[journals, searchResult(hit("Darkness", 0), hit("Notes after dark", 1))],
			[items, searchResult(hit("Dark chocolate", 0), hit("Darkroom kit", 2))],
		]);

		expect(groupLabels(commit)).toEqual([
			["Top results", ["Dark", "Darkness", "Dark chocolate", "Fix dark theme", "Notes after dark"]],
		]);
	});

	it("puts the closest misspelt name first, whichever view holds it", () => {
		const [tasks, journals] = resultViews();
		const commit = commitOf("wildwod", [
			[tasks, searchResult(hit("Will Wood", 0.375))],
			[journals, searchResult(hit("Wildwood", 0.25))],
		]);

		expect(groupLabels(commit)).toEqual([["Top results", ["Wildwood", "Will Wood"]]]);
	});

	it("offers one filter per view with matches plus pages, falling back to all", () => {
		const [tasks, journals] = resultViews();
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

	it("scopes results to the chosen view", () => {
		const [tasks, journals] = resultViews();
		const commit = commitOf("dark", [
			[tasks, searchResult(hit("Dark"), hit("Dark roast"))],
			[journals, searchResult(hit("Darkness"))],
		]);

		expect(groupLabels(commit, "tasks")).toEqual([["View tasks", ["Dark", "Dark roast"]]]);
		expect(groupLabels(commit, "journals")).toEqual([["View journals", ["Darkness"]]]);
	});

	it("flags empty searches independently of failed views", () => {
		const [tasks, journals, items] = resultViews();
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

		expect(withHit.empty).toBe(false);
		expect(nothing.empty).toBe(true);
		expect(nothing.failed).toEqual(["View journals"]);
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
