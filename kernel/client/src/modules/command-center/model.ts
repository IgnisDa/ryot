import type { JournalMoment } from "@ryot-io/contract/modules/applications/history";
import type {
	ApplicationArrangement,
	ApplicationDestination,
} from "@ryot-io/contract/modules/applications/schemas";
import type { TrackerMatches } from "@ryot-io/contract/modules/applications/trackers";
import type { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { SavedViewReference } from "@ryot-io/contract/modules/plugins/references";
import type { PluginExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import {
	EntityBrowserSavedViewSettings,
	type SavedViewDisplayValue,
} from "@ryot-io/contract/modules/saved-views/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { RyotClientError } from "@ryot-io/plugin-client-sdk";
import { decodeLibrarySearch, decodeLibrarySimilar } from "@ryot-io/ryotql-recipes/library-search";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import type { SavedViewRecord } from "@ryot-io/ryotql-recipes/saved-view-records";
import type { LibrarySearchHit, LibrarySearchResult } from "@ryot-io/ryotql-recipes/saved-views";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { Effect, Fiber, Result, Schema } from "effect";

import { ASSISTANT_NAME } from "#/modules/assistant/presentation";
import type { PinnedAction } from "#/modules/home/daily-actions";
import { savedViewHref } from "#/modules/plugins/catalog/location";
import { settingsGroups } from "#/modules/settings/sections";

export const SEARCH_DEBOUNCE_MS = 120;
export const COMMIT_BUDGET_MS = 450;
const LIBRARY_HITS_PER_VIEW = 8;
/** Shorter queries share too few letter groups with a name to tell a misspelling from another word. */
const SIMILAR_QUERY_MIN = 4;
const TOP_RESULT_LIMIT = 5;
const PAGE_PREVIEW_LIMIT = 3;
const IDLE_GROUP_LIMIT = 4;
const RECORD_PREVIEW_LIMIT = 3;

type Translate = (message: Message) => Text;
type Arrangement = typeof ApplicationArrangement.Type;

export const ALL_FILTER = "all";
export const PAGES_FILTER = "pages";
export const RECORDS_FILTER = "records";

export type RecordMatch = (typeof TrackerMatches.Type)["matches"][number];

export type CommandFilter = {
	readonly key: string;
	readonly label: Text;
	readonly count?: number | undefined;
};

export type CommandGroup = {
	readonly key: string;
	readonly heading: string;
	readonly count?: number | undefined;
	readonly options: readonly CommandOption[];
};

export type CommandResults = {
	readonly empty: boolean;
	readonly filter: string;
	readonly failed: readonly string[];
	readonly groups: readonly CommandGroup[];
	readonly filters: readonly CommandFilter[];
};

export type LibraryCommit = {
	readonly query: string;
	readonly complete: boolean;
	readonly records: undefined | RecordsOutcome;
	readonly outcomes: readonly { readonly view: LibraryView; readonly outcome: ViewOutcome }[];
};

export type LibraryView = {
	readonly id: string;
	readonly href: string;
	readonly icon: string;
	readonly name: string;
	/** Whether the view can also look for titles spelled much like a query. */
	readonly similar: boolean;
	readonly scope: readonly string[];
	readonly reference: SavedViewReference;
	readonly settings: EntityBrowserSavedViewSettings;
};

export type CommandOption = {
	readonly id: string;
	readonly href: string;
	readonly icon: string;
	readonly label: string;
	readonly group: string;
	readonly scope: SearchScope;
	readonly tag?: string | undefined;
	/** Runs instead of opening `href`. */
	readonly action?: undefined | "sign-out";
	readonly description?: string | undefined;
	readonly art?: undefined | { readonly image: null | AssetLocator };
};

type SearchScope = null | readonly string[];

type ViewOutcome = Result.Result<LibrarySearchResult, "failed">;
type RecordsOutcome = Result.Result<readonly RecordMatch[], "failed">;

const matchesText = (text: string, query: string) =>
	text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());

const destinationScope = (key: string) => `destination:${key}`;
const schemaScope = (owner: string, slug: string) => `schema:${owner}:${slug}`;
const KERNEL_OWNER = "kernel";

export const activeDestinations = (arrangement: Arrangement): readonly ApplicationDestination[] => {
	const byKey = new Map(arrangement.catalog.map((destination) => [destination.key, destination]));
	return arrangement.active.flatMap((key) => byKey.get(key) ?? []);
};

export const everyDestination = (arrangement: Arrangement): readonly ApplicationDestination[] => {
	const active = new Set(arrangement.active);
	return [
		...activeDestinations(arrangement),
		...arrangement.catalog.filter(({ key }) => !active.has(key)),
	];
};

export const scopeCoverage = (
	destinations: readonly ApplicationDestination[],
): ReadonlySet<string> =>
	new Set(
		destinations.flatMap((destination) => [
			destinationScope(destination.key),
			...destination.search.map((slug) => schemaScope(destination.packageId ?? KERNEL_OWNER, slug)),
		]),
	);

export const withinScope = (scope: SearchScope, coverage: ReadonlySet<string>) =>
	scope === null || scope.every((part) => coverage.has(part));

type ScopeSources = {
	readonly plugins: PluginClientCatalog;
	readonly destinations: readonly ApplicationDestination[];
};

const libraryViewScope = (
	sources: ScopeSources,
	href: string,
	settings: EntityBrowserSavedViewSettings,
): readonly string[] => {
	const destination = sources.destinations.find(
		(candidate) => candidate.kind === "view" && candidate.href === href,
	);
	if (destination !== undefined) {
		return [destinationScope(destination.key)];
	}
	return settings.subject.schemas.map(({ slug, owner }) => {
		if (owner.kind === "kernel") {
			return schemaScope(KERNEL_OWNER, slug);
		}
		if (owner.kind === "package") {
			return schemaScope(owner.packageId, slug);
		}
		const plugin = sources.plugins.find(({ pluginId }) => pluginId === owner.pluginId);
		return schemaScope(plugin?.packageId ?? `plugin:${owner.pluginId}`, slug);
	});
};

export const destinationOptions = (input: {
	readonly t: Translate;
	readonly destinations: readonly ApplicationDestination[];
}): readonly CommandOption[] => {
	const { t } = input;
	const group = t(kernelMessage("client.command-center.go-to"));
	const settings = t(kernelMessage("client.settings.title"));
	return [
		...input.destinations.map((destination) => ({
			group,
			icon: destination.icon,
			href: destination.href,
			id: `destination:${destination.key}`,
			scope: [destinationScope(destination.key)],
			label: formatDisplayText(t, destination.name),
		})),
		{
			group,
			scope: null,
			href: "/assistant",
			icon: "message-circle",
			id: "kernel:assistant",
			label: t(kernelMessage("client.route.assistant.conversations", { name: ASSISTANT_NAME })),
		},
		{
			group,
			scope: null,
			label: settings,
			icon: "settings",
			href: "/settings",
			id: "kernel:settings",
		},
		...settingsGroups.flatMap((settingsGroup) =>
			settingsGroup.sections.map((section) => ({
				group,
				scope: null,
				icon: section.icon,
				href: section.path,
				description: settings,
				id: `settings:${section.slug}`,
				label: formatDisplayText(t, section.label),
			})),
		),
		{
			group,
			scope: null,
			href: "/navigation",
			id: "kernel:navigation",
			icon: "sliders-horizontal",
			label: t(kernelMessage("client.shell.customize.title")),
		},
		{
			group,
			scope: null,
			icon: "logout",
			action: "sign-out",
			id: "kernel:sign-out",
			href: "/settings/account",
			label: t(kernelMessage("common.action.sign-out")),
		},
	];
};

/** What someone logged lately, each opening its title. */
export const loggedOptions = (
	t: Translate,
	moments: readonly JournalMoment[],
): readonly CommandOption[] =>
	moments.flatMap(({ key, icon, href, image, label, title }) =>
		href === null
			? []
			: [
					{
						icon,
						href,
						scope: null,
						art: { image },
						id: `logged:${key}`,
						label: formatDisplayText(t, title),
						description: formatDisplayText(t, label),
						group: t(kernelMessage("client.command-center.logged")),
					},
				],
	);

export const logOptions = (
	t: Translate,
	actions: readonly PinnedAction[],
): readonly CommandOption[] =>
	actions.map(({ key, icon, name, tracker }) => ({
		icon,
		id: `log:${key}`,
		href: tracker.actionHref,
		scope: [destinationScope(key)],
		group: t(kernelMessage("client.home.journal.log")),
		label: t(kernelMessage("client.home.pinned.log", { name: formatDisplayText(t, name) })),
	}));

const filterOptions = (options: readonly CommandOption[], query: string) =>
	query.trim() === "" ? options : options.filter(({ label }) => matchesText(label, query));

export const libraryViews = (
	records: readonly SavedViewRecord[],
	t: Translate,
	sources: ScopeSources,
): readonly LibraryView[] =>
	records.flatMap((record): readonly LibraryView[] => {
		const dataSources = record.dataSources;
		if (
			dataSources === null ||
			record.renderer.kind !== "kernel" ||
			record.renderer.name !== "entity-browser"
		) {
			return [];
		}
		const settings = Schema.decodeUnknownResult(EntityBrowserSavedViewSettings)(record.settings);
		const href = savedViewHref(record.reference, record.packageId);
		if (
			Result.isFailure(settings) ||
			href === undefined ||
			settings.success.controls?.search === undefined ||
			!("librarySearch" in dataSources.queries)
		) {
			return [];
		}
		return [
			{
				href,
				id: record.id,
				icon: record.icon,
				settings: settings.success,
				reference: record.reference,
				name: formatDisplayText(t, record.name),
				similar: "librarySimilar" in dataSources.queries,
				scope: libraryViewScope(sources, href, settings.success),
			},
		];
	});

type LibraryExecute<Failure> = (request: PluginExecutionRequest) => Effect.Effect<unknown, Failure>;
const searchLibraryView = <Failure>(
	view: LibraryView,
	query: string,
	execute: LibraryExecute<Failure>,
): Effect.Effect<LibrarySearchResult, Failure | RyotClientError> =>
	Effect.gen(function* () {
		const search = view.settings.controls?.search;
		if (search === undefined) {
			return yield* new RyotClientError({ reason: "invalid-input" });
		}
		const argumentsValue = { [search]: query };
		const results = yield* Effect.all(
			{
				count: execute({
					arguments: argumentsValue,
					source: {
						result: "count",
						kind: "savedView",
						query: "librarySearch",
						reference: view.reference,
					},
				}),
				hits: execute({
					arguments: argumentsValue,
					pages: { librarySearch: { limit: LIBRARY_HITS_PER_VIEW } },
					source: { kind: "savedView", query: "librarySearch", reference: view.reference },
				}),
			},
			{ concurrency: 2 },
		);
		const decoded = decodeLibrarySearch(
			results.hits,
			results.count,
			view.settings.summary.subtitle?.displayKind ?? null,
		);
		return Result.isFailure(decoded)
			? yield* new RyotClientError({ reason: "malformed-result" })
			: decoded.success;
	});

/** Titles spelled much like the query, for when nothing matches it exactly. */
const searchSimilar = <Failure>(
	view: LibraryView,
	query: string,
	execute: LibraryExecute<Failure>,
): Effect.Effect<LibrarySearchResult, Failure | RyotClientError> =>
	Effect.gen(function* () {
		const search = view.settings.controls?.search;
		if (search === undefined || !view.similar) {
			return { hits: [], total: 0 };
		}
		const hits = yield* execute({
			arguments: { [search]: query },
			pages: { librarySimilar: { limit: LIBRARY_HITS_PER_VIEW } },
			source: { kind: "savedView", query: "librarySimilar", reference: view.reference },
		});
		const decoded = decodeLibrarySimilar(hits, view.settings.summary.subtitle?.displayKind ?? null);
		return Result.isFailure(decoded)
			? yield* new RyotClientError({ reason: "malformed-result" })
			: decoded.success;
	});

const foundNothing = (
	outcomes: Iterable<ViewOutcome>,
	records: undefined | RecordsOutcome,
): boolean =>
	records !== undefined &&
	Result.isSuccess(records) &&
	records.success.length === 0 &&
	[...outcomes].every((outcome) => Result.isSuccess(outcome) && outcome.success.total === 0);

export const runLibrarySearch = <Failure>(input: {
	readonly query: string;
	readonly views: readonly LibraryView[];
	readonly execute: LibraryExecute<Failure>;
	readonly onCommit: (commit: LibraryCommit) => void;
	readonly searchRecords: Effect.Effect<readonly RecordMatch[], unknown>;
}) =>
	Effect.gen(function* () {
		yield* Effect.sleep(SEARCH_DEBOUNCE_MS);
		const settled = new Map<string, ViewOutcome>();
		const shown: LibraryView[] = [];
		let records: undefined | RecordsOutcome;
		let committed = false;
		let finished = false;
		const needsSimilar = () =>
			input.query.length >= SIMILAR_QUERY_MIN && foundNothing(settled.values(), records);
		const commit = () =>
			input.onCommit({
				records,
				query: input.query,
				complete:
					settled.size === input.views.length &&
					records !== undefined &&
					(finished || !needsSimilar()),
				outcomes: shown.flatMap((view) => {
					const outcome = settled.get(view.id);
					return outcome === undefined ? [] : [{ view, outcome }];
				}),
			});
		const searches = yield* Effect.forkChild(
			Effect.all(
				[
					input.searchRecords.pipe(
						Effect.match({
							onFailure: (): RecordsOutcome => Result.fail("failed"),
							onSuccess: (matches): RecordsOutcome => Result.succeed(matches),
						}),
						Effect.flatMap((outcome) =>
							Effect.sync(() => {
								records = outcome;
								if (committed) {
									commit();
								}
							}),
						),
					),
					Effect.forEach(
						input.views,
						(view) =>
							searchLibraryView(view, input.query, input.execute).pipe(
								Effect.match({
									onFailure: (): ViewOutcome => Result.fail("failed"),
									onSuccess: (result): ViewOutcome => Result.succeed(result),
								}),
								Effect.flatMap((outcome) =>
									Effect.sync(() => {
										settled.set(view.id, outcome);
										if (committed) {
											shown.push(view);
											commit();
										}
									}),
								),
							),
						{ discard: true, concurrency: "unbounded" },
					),
				],
				{ discard: true, concurrency: 2 },
			),
		);
		yield* Effect.race(Fiber.join(searches), Effect.sleep(COMMIT_BUDGET_MS));
		committed = true;
		shown.push(...input.views.filter(({ id }) => settled.has(id)));
		commit();
		yield* Fiber.join(searches);
		if (needsSimilar()) {
			yield* Effect.forEach(
				input.views,
				(view) =>
					searchSimilar(view, input.query, input.execute).pipe(
						Effect.map((result) => settled.set(view.id, Result.succeed(result))),
						Effect.ignore,
					),
				{ discard: true, concurrency: "unbounded" },
			);
			finished = true;
			commit();
		}
	});

const recordOption = (group: string, match: RecordMatch): CommandOption => {
	const target = new URLSearchParams(
		match.entryId === null ? { item: match.itemId } : { entry: match.entryId },
	);
	return {
		group,
		scope: null,
		label: match.itemName,
		icon: "clipboard-list",
		tag: match.trackerName,
		description: match.excerpt === "" ? undefined : match.excerpt,
		id: `record:${match.trackerId}:${match.entryId ?? match.itemId}`,
		href: `/trackers/${encodeURIComponent(match.trackerId)}?${target.toString()}`,
	};
};

type DisplayValueText = (value: SavedViewDisplayValue) => string;

const hitOption = (
	displayValue: DisplayValueText,
	view: LibraryView,
	hit: LibrarySearchHit,
): CommandOption => {
	const subtitle = hit.subtitle === null ? "" : displayValue(hit.subtitle);
	return {
		tag: view.name,
		icon: view.icon,
		label: hit.name,
		group: view.name,
		scope: view.scope,
		id: `entity:${view.id}:${hit.entityId}`,
		href: `/e/${encodeURIComponent(hit.entityId)}`,
		description: subtitle === "" ? undefined : subtitle,
		art: view.settings.summary.image === null ? undefined : { image: hit.image },
	};
};

type FoundView = { readonly view: LibraryView; readonly result: LibrarySearchResult };

export const rankedHits = (found: readonly FoundView[], query: string) => {
	const exact = query.toLocaleLowerCase();
	return sortBy(
		found.flatMap(({ view, result }) => result.hits.map((hit) => ({ hit, view }))),
		[({ hit }) => hit.rank, ({ hit }) => hit.name.toLocaleLowerCase() !== exact],
	);
};

/** What Search opens on: what someone was busy with, or every page while there is nothing yet. */
export const idleGroups = (input: {
	readonly t: Translate;
	readonly log: readonly CommandOption[];
	readonly logged: readonly CommandOption[];
	readonly recents: readonly CommandOption[];
	readonly destinations: readonly CommandOption[];
}): readonly CommandGroup[] => {
	const group = (key: string, heading: Message, options: readonly CommandOption[]) => ({
		key,
		heading: input.t(heading),
		options: options.slice(0, IDLE_GROUP_LIMIT),
	});
	const recents = group("recents", kernelMessage("client.command-center.recent"), input.recents);
	const opened = new Set(recents.options.map(({ href }) => href));
	const groups = [
		recents,
		group(
			"logged",
			kernelMessage("client.command-center.logged"),
			input.logged.filter(({ href }) => !opened.has(href)),
		),
		group("log", kernelMessage("client.home.journal.log"), input.log),
	].filter(({ options }) => options.length > 0);
	return recents.options.length > 0 || input.logged.length > 0
		? groups
		: [
				...groups,
				{
					key: "go-to",
					options: input.destinations,
					heading: input.t(kernelMessage("client.command-center.go-to")),
				},
			];
};

export const commandResults = (input: {
	readonly t: Translate;
	readonly filter: string;
	readonly commit: LibraryCommit;
	readonly displayValue: DisplayValueText;
	readonly destinations: readonly CommandOption[];
}): CommandResults => {
	const { query, outcomes } = input.commit;
	const found = outcomes.flatMap(({ view, outcome }): readonly FoundView[] =>
		Result.isSuccess(outcome) && outcome.success.total > 0
			? [{ view, result: outcome.success }]
			: [],
	);
	const records = input.commit.records;
	const matches = records !== undefined && Result.isSuccess(records) ? records.success : [];
	const failed = [
		...outcomes.flatMap(({ view, outcome }) => (Result.isFailure(outcome) ? [view.name] : [])),
		...(records !== undefined && Result.isFailure(records)
			? [input.t(kernelMessage("client.command-center.trackers-source"))]
			: []),
	];
	const pages = filterOptions(input.destinations, query);
	const pagesHeading = input.t(kernelMessage("client.command-center.pages"));
	const recordsHeading = input.t(kernelMessage("client.command-center.trackers"));
	const recordOptions = matches.map((match) => recordOption(recordsHeading, match));
	const filters: readonly CommandFilter[] = [
		{ key: ALL_FILTER, label: input.t(kernelMessage("client.command-center.all")) },
		...found.map(({ view, result }) => ({
			key: view.id,
			count: result.total,
			label: formatDisplayText(input.t, view.name),
		})),
		...(matches.length > 0
			? [{ key: RECORDS_FILTER, count: matches.length, label: recordsHeading }]
			: []),
		...(pages.length > 0 ? [{ key: PAGES_FILTER, count: pages.length, label: pagesHeading }] : []),
	];
	const filter = filters.some(({ key }) => key === input.filter) ? input.filter : ALL_FILTER;
	if (filter === PAGES_FILTER) {
		return {
			filter,
			failed,
			filters,
			empty: false,
			groups: [{ key: "pages", options: pages, heading: pagesHeading }],
		};
	}
	if (filter === RECORDS_FILTER) {
		return {
			filter,
			failed,
			filters,
			empty: false,
			groups: [
				{ key: "records", count: matches.length, options: recordOptions, heading: recordsHeading },
			],
		};
	}
	const scoped = found.find(({ view }) => view.id === filter);
	if (scoped !== undefined) {
		return {
			filter,
			failed,
			filters,
			empty: false,
			groups: [
				{
					key: scoped.view.id,
					heading: scoped.view.name,
					count: scoped.result.total,
					options: scoped.result.hits.map((hit) => hitOption(input.displayValue, scoped.view, hit)),
				},
			],
		};
	}
	const top = rankedHits(found, query).slice(0, TOP_RESULT_LIMIT);
	const groups: readonly CommandGroup[] = [
		{
			key: "top",
			count: found.reduce((total, { result }) => total + result.total, 0),
			heading: input.t(kernelMessage("client.command-center.top-results")),
			options: top.map(({ hit, view }) => hitOption(input.displayValue, view, hit)),
		},
		{
			key: "records",
			count: matches.length,
			heading: recordsHeading,
			options: recordOptions.slice(0, RECORD_PREVIEW_LIMIT),
		},
		{ key: "pages", heading: pagesHeading, options: pages.slice(0, PAGE_PREVIEW_LIMIT) },
	];
	return {
		filter,
		failed,
		filters,
		groups: groups.filter(({ options }) => options.length > 0),
		empty: top.length === 0 && pages.length === 0 && matches.length === 0,
	};
};

export const selectableOptions = (groups: readonly CommandGroup[]) =>
	groups.flatMap(({ options }) => options);
