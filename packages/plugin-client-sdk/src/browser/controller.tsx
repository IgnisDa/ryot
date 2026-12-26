import type { EntitySyncState } from "@ryot-io/contract/modules/entities/schemas";
import type { RowsPageInfo } from "@ryot-io/contract/modules/ryotql/language";
import type { EntityBrowserLayout } from "@ryot-io/contract/modules/saved-views/schemas";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	Button,
	type ItemSelection,
	type MenuItem,
	ResultsSkeleton,
	ScreenBarButton,
	SearchField,
	SegmentedControl,
	Select,
	useValueChange,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { isEnrichmentActive, SyncCountLine } from "@ryot-io/plugin-ui-sdk/sync";
import type { BrowseSortChoice } from "@ryot-io/ryotql-recipes/browse";
import {
	activeRuleCount,
	decodeFilterParam,
	encodeFilterParam,
} from "@ryot-io/ryotql-recipes/filters";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import type { Effect } from "effect";
import { type ReactNode, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import type { RyotShareRequest } from "../client/adapter";
import type { RyotClient } from "../client/client";
import { FilterChips, FilterRules, type ViewFilter, type ViewFilterField } from "../filters";
import { useDisplayText } from "../i18n/messages";
import { usePageShortcut, usePluginLocation, useRyotViewport } from "../navigation/routing";
import {
	chosenViewLayout,
	normalizeViewSearch,
	PluginScreenFrame,
	viewLayoutOptions,
	viewResultLabel,
} from "../plugin-screen";
import { createRyotQuery, type RyotQuery } from "../queries/definitions";
import { useRyotQuery } from "../queries/hooks";
import { useShare } from "../queries/host-screen";
import { paginationItems } from "../queries/pagination";
import { useRyotInfiniteQuery } from "../queries/pagination-hook";
import { useRyot, useRyotSchedule } from "../queries/provider";
import { useEntityRefresh } from "../refresh/entity-hooks";
import type { EntitySettle } from "../refresh/settle";
import { useBulkRun } from "./bulk-run";
import { emptySelection, useEntitySelection } from "./selection";
import {
	BrowserSelectionBar,
	type BrowserSelectionInput,
	type BrowserSelectionSource,
} from "./selection-bar";
import {
	type AddAction,
	BrowserEmpty,
	BrowserInlineError,
	BrowserNoMatches,
	BrowserPagination,
} from "./states";

export type BrowserCountSource = (
	client: RyotClient,
	input: BrowserSelectionInput,
) => Effect.Effect<number, Error>;

export type BrowserQueryInput = BrowserSelectionInput & {
	readonly sortChoice: string;
	readonly cursor: null | string;
};

export type BrowserSorting = {
	readonly choices: readonly BrowseSortChoice[];
	readonly toggle: (choice: BrowseSortChoice) => void;
	readonly current:
		undefined | { readonly choice: BrowseSortChoice; readonly direction: "asc" | "desc" };
};

export type BrowserResultsInput<Page extends BrowserPage> = {
	readonly settled: EntitySettle;
	readonly pages: readonly Page[];
	readonly sorting: BrowserSorting;
	readonly layout: EntityBrowserLayout;
	readonly controls: BrowserSelectionInput;
	readonly selection: undefined | ItemSelection;
	readonly items: readonly Page["items"][number][];
};

type ShareList = Extract<RyotShareRequest["target"], { readonly kind: "list" }>["source"];

type BrowserItem = {
	readonly entityId: string;
	readonly name: null | string;
	readonly sync?: undefined | EntitySyncState;
};

type BrowserControls = {
	readonly sort: string;
	readonly search: string;
	readonly layout: EntityBrowserLayout;
	readonly filter: undefined | ViewFilter;
};

type BrowserPage = {
	readonly items: readonly BrowserItem[];
	readonly pageInfo: Partial<typeof RowsPageInfo.Type> &
		Pick<typeof RowsPageInfo.Type, "hasMore" | "nextCursor">;
};

type EntityBrowserControllerProps<Page extends BrowserPage, Failure extends Error> = {
	readonly icon: string;
	readonly name: string;
	readonly errorTitle: Text;
	readonly identityKey: string;
	/** Another way to fill an empty list, beside `add`. */
	readonly emptyAction?: ReactNode;
	readonly add?: AddAction | undefined;
	/** What the list shows now, as something to share. */
	readonly share?: undefined | ShareList;
	readonly emptyTitle?: Text | undefined;
	readonly canSearch?: boolean | undefined;
	readonly knownTotal?: number | undefined;
	readonly emptyMessage?: Text | undefined;
	readonly defaultLayout: EntityBrowserLayout;
	readonly defaultSortLabel?: Text | undefined;
	readonly count?: undefined | BrowserCountSource;
	readonly layouts: readonly EntityBrowserLayout[];
	readonly filterFields: readonly ViewFilterField[];
	readonly sortChoices: readonly BrowseSortChoice[];
	readonly selection?: undefined | BrowserSelectionSource;
	readonly noun?: undefined | ((count: number) => string);
	readonly menuActions?: undefined | ReadonlyArray<MenuItem>;
	readonly query: RyotQuery<BrowserQueryInput, Page, Failure>;
	readonly renderResults: (input: BrowserResultsInput<Page>) => ReactNode;
	/** Shown above the results; `state` tells an empty list from one that is still loading. */
	readonly renderSummary?: undefined | ((state: "empty" | "filled" | "loading") => ReactNode);
};

const MAX_TABLE_INTEREST = 500;

const syncSummary = (items: readonly BrowserItem[]) => ({
	populating: items.filter(({ sync }) => sync && isEnrichmentActive(sync.populationStatus)).length,
	translating: items.filter(({ sync }) => sync && isEnrichmentActive(sync.translationStatus))
		.length,
});

const browserIdentity = (
	key: string,
	search: string,
	sort: string,
	filter: undefined | ViewFilter,
) => JSON.stringify([key, search, sort, encodeFilterParam(filter)]);

const controlsKey = (controls: BrowserControls) =>
	JSON.stringify([
		controls.layout,
		controls.search,
		controls.sort,
		encodeFilterParam(controls.filter),
	]);

const useBrowserSorting = ({
	onSort,
	choices,
	current,
	sortChoice,
}: Pick<BrowserSorting, "choices" | "current"> & {
	readonly sortChoice: string;
	readonly onSort: (sort: string) => void;
}): BrowserSorting =>
	useMemo(
		() => ({
			choices,
			current,
			toggle: ({ key, defaultDirection }) => {
				const opposite = defaultDirection === "asc" ? "desc" : "asc";
				const selected = sortChoice === `${key}-${defaultDirection}`;
				onSort(`${key}-${selected ? opposite : defaultDirection}`);
			},
		}),
		[choices, current, onSort, sortChoice],
	);

export function EntityBrowserController<Page extends BrowserPage, Failure extends Error>({
	add,
	name,
	icon,
	noun,
	query,
	count,
	share,
	selection,
	errorTitle,
	knownTotal,
	emptyTitle,
	sortChoices,
	identityKey,
	menuActions,
	emptyAction,
	emptyMessage,
	filterFields,
	renderResults,
	renderSummary,
	defaultLayout,
	canSearch = true,
	defaultSortLabel,
	layouts: availableLayouts,
}: EntityBrowserControllerProps<Page, Failure>) {
	const t = useT();
	const displayText = useDisplayText();
	const formatters = useFormatters();
	const ryot = useRyot();
	const schedule = useRyotSchedule();
	const location = usePluginLocation();
	const { compact, safeAreaBottom } = useRyotViewport();
	const params = new URLSearchParams(location.search);
	const requestedSort = params.get("sort") ?? "";
	const requestedSearch = params.get("search") ?? "";
	const requestedControls: BrowserControls = {
		search: canSearch ? requestedSearch : "",
		filter: decodeFilterParam(params.get("filters"), filterFields),
		layout: chosenViewLayout(location.search, availableLayouts, defaultLayout),
		sort: sortChoices.some(
			({ key }) => requestedSort === `${key}-asc` || requestedSort === `${key}-desc`,
		)
			? requestedSort
			: "",
	};
	const [controls, setControls] = useState(requestedControls);
	const [draftSearch, setDraftSearch] = useState(requestedControls.search);
	const controlsRef = useRef(controls);
	const publishedControls = useRef<BrowserControls[]>([]);
	const pendingSearch = useRef<
		| undefined
		| {
				readonly identity: string;
				readonly controls: BrowserControls;
				readonly update: Record<string, null | string>;
		  }
	>(undefined);
	const { layout, filter, sort: sortChoice, search: searchText } = controls;
	const selectedSort = sortChoices.find(
		({ key }) => sortChoice === `${key}-asc` || sortChoice === `${key}-desc`,
	);
	const ascending = selectedSort !== undefined && sortChoice === `${selectedSort.key}-asc`;
	const direction = ascending ? selectedSort.ascending : selectedSort?.descending;
	const directionLabel =
		direction === undefined
			? t(kernelMessage("sdk.browser.sort-default-direction"))
			: displayText(direction);
	const directionIcon = ascending ? "arrow-up" : "arrow-down";
	const filterCount = activeRuleCount(filter);
	const [total, setTotal] = useState<number>();
	const [searchOpen, setSearchOpen] = useState(false);
	const [optionsOpen, setOptionsOpen] = useState(false);
	const searchInput = useRef<HTMLInputElement>(null);
	const searchTrigger = useRef<HTMLButtonElement>(null);
	const identity = browserIdentity(identityKey, searchText, sortChoice, filter);
	const result = useRyotInfiniteQuery(
		query,
		{ searchText, sortChoice, identityKey, filter: filter ?? null },
		{
			initialPageParam: null,
			getNextPageParam: nextPageCursor,
			getPageInput: (input, cursor: null | string) => ({
				cursor,
				filter: input.filter,
				searchText: input.searchText,
				sortChoice: input.sortChoice,
			}),
		},
	);
	const selecting = useEntitySelection(
		JSON.stringify([identity, result.pages[0]?.pageInfo.sourceRevisions]),
	);
	const bulkRun = useBulkRun(selecting);
	const staleCollection = result.stale;
	useValueChange(staleCollection, () => {
		if (staleCollection) {
			selecting.exit();
		}
	});
	const state = useMemo(
		() =>
			result.data === undefined
				? undefined
				: {
						identity,
						pages: result.pages,
						pageInfo: result.data.pageInfo,
						items: paginationItems(
							result.pages,
							(page) => page.items,
							(item) => item.entityId,
						),
					},
		[identity, result.pages, result.data],
	);
	const requestedKey = controlsKey(requestedControls);
	useValueChange(requestedKey, () => {
		const acknowledged = publishedControls.current.findIndex(
			(published) => controlsKey(published) === requestedKey,
		);
		if (acknowledged !== -1) {
			publishedControls.current.splice(0, acknowledged + 1);
			return;
		}
		publishedControls.current = [];
		pendingSearch.current = undefined;
		controlsRef.current = requestedControls;
		setControls(requestedControls);
		setDraftSearch(requestedControls.search);
	});
	useEffect(() => {
		controlsRef.current = controls;
	}, [controls]);

	useValueChange(identity, () => {
		setTotal(undefined);
	});
	const replacePageSearch = (
		update: Record<string, null | string>,
		next: Partial<BrowserControls>,
	) => {
		const previous = publishedControls.current.at(-1) ?? requestedControls;
		const published = { ...previous, ...next };
		if (controlsKey(published) === controlsKey(previous)) {
			return;
		}
		publishedControls.current.push(published);
		ryot.navigation.pageSearch.replace(update);
	};
	const publishSearch = useEffectEvent(replacePageSearch);
	useEffect(() => {
		const pending = pendingSearch.current;
		if (!pending || pending.identity !== identity || state?.identity !== identity) {
			return;
		}
		pendingSearch.current = undefined;
		publishSearch(pending.update, {
			sort: pending.controls.sort,
			search: pending.controls.search,
			filter: pending.controls.filter,
		});
	}, [identity, state]);

	const narrowed = searchText !== "" || filter !== undefined;
	const unfiltered = !narrowed && knownTotal !== undefined;
	const transitioning = state?.identity !== identity;
	const current = transitioning ? { items: [], pages: [], pageInfo: null } : state;
	const initial = current.pageInfo === null;
	const hasMore = current.pageInfo?.hasMore ?? false;
	const hasItems = current.items.length > 0;
	const layouts = viewLayoutOptions
		.filter(({ value }) => availableLayouts.includes(value))
		.map((option) => Object.assign({}, option, { label: t(option.label) }));
	const summary = syncSummary(current.items);
	const knownMatching = unfiltered ? knownTotal : total;
	const tableIds =
		layout === "table"
			? current.items
					.slice(0, MAX_TABLE_INTEREST)
					.map(({ entityId }) => entityId)
					.join("\u0000")
			: "";
	const tableInterest = useMemo(
		() => ({ foreground: [], visible: tableIds === "" ? [] : tableIds.split("\u0000") }),
		[tableIds],
	);
	const { settled } = useEntityRefresh({
		interest: tableInterest,
		onRefresh: result.refresh,
		identity: `${identity}:${layout}`,
		blocked: transitioning || result.isFetching,
	});

	const setQueryControls = (
		update: Partial<Pick<BrowserControls, "sort" | "search" | "filter">>,
	) => {
		const next = { ...controlsRef.current, ...update };
		const nextIdentity = browserIdentity(identityKey, next.search, next.sort, next.filter);
		if (
			nextIdentity ===
			browserIdentity(
				identityKey,
				controlsRef.current.search,
				controlsRef.current.sort,
				controlsRef.current.filter,
			)
		) {
			return;
		}
		controlsRef.current = next;
		pendingSearch.current = {
			controls: next,
			identity: nextIdentity,
			update: {
				sort: next.sort || null,
				search: next.search || null,
				filters: encodeFilterParam(next.filter),
			},
		};
		setControls(next);
	};
	const setFilter = (next: undefined | ViewFilter) => setQueryControls({ filter: next });
	const commitSearch = (value: string) => setQueryControls({ search: normalizeViewSearch(value) });
	const commitDraftSearch = useEffectEvent((value: string) => commitSearch(value));
	const setLayout = (value: string) => {
		if (value !== "grid" && value !== "list" && value !== "table") {
			return;
		}
		const next: BrowserControls = { ...controlsRef.current, layout: value };
		controlsRef.current = next;
		setControls(next);
		replacePageSearch({ layout: value }, { layout: value });
	};
	const closeSearch = () => {
		setSearchOpen(false);
		searchTrigger.current?.focus();
	};
	useEffect(
		() => schedule.after(300, () => commitDraftSearch(draftSearch)),
		[draftSearch, schedule],
	);
	const selectionActive = !staleCollection && selecting.selection !== null;
	usePageShortcut("A", () => add?.open(), { enabled: add !== undefined && !selectionActive });
	usePageShortcut("/", () => (compact ? setSearchOpen(true) : searchInput.current?.focus()), {
		enabled: canSearch,
	});

	const itemSelection: undefined | ItemSelection = selectionActive
		? {
				isSelected: selecting.isSelected,
				toggle: (id) => bulkRun.reselect(() => selecting.toggle(id)),
			}
		: undefined;
	const openShare = useShare();
	const empty =
		!initial && !hasItems && searchText === "" && draftSearch === "" && filter === undefined;
	let listState: "empty" | "filled" | "loading" = empty ? "empty" : "filled";
	if (initial) {
		listState = "loading";
	}
	const shareList = () =>
		share &&
		openShare({
			kind: "list",
			source: share,
			...(filter === undefined ? {} : { filter }),
			...(sortChoice === "" ? {} : { sort: sortChoice }),
		});
	const actions: ReadonlyArray<MenuItem> = [
		...(menuActions ?? []),
		...(selection !== undefined && hasItems && !selectionActive && !staleCollection
			? [
					{
						key: "select",
						icon: "circle-check",
						label: t(kernelMessage("sdk.browser.select")),
						onSelect: () => bulkRun.reselect(selecting.start),
					},
				]
			: []),
		...(share && !empty
			? [
					{
						key: "share",
						icon: "share",
						onSelect: shareList,
						label: t(kernelMessage("common.action.share")),
					},
				]
			: []),
	];

	const searchField = (className: string, autoFocus = false) => (
		<SearchField
			shortcut="/"
			value={draftSearch}
			className={className}
			autoFocus={autoFocus}
			inputRef={searchInput}
			onChange={setDraftSearch}
			onSubmit={() => commitSearch(draftSearch)}
			label={t(kernelMessage("sdk.browser.search-view", { name }))}
		/>
	);
	const sorting = useBrowserSorting({
		sortChoice,
		choices: sortChoices,
		onSort: (sort) => setQueryControls({ sort }),
		current: selectedSort && { choice: selectedSort, direction: ascending ? "asc" : "desc" },
	});
	let content: ReactNode;
	if (initial && result.isError) {
		content = <BrowserInlineError title={errorTitle} onRetry={result.refetch} />;
	} else if (initial && result.isPending) {
		content = (
			<ResultsSkeleton
				layout={layout}
				label={t(
					kernelMessage(searchText === "" ? "common.status.loading" : "sdk.browser.searching"),
				)}
			/>
		);
	} else if (!hasItems && narrowed) {
		content = (
			<BrowserNoMatches
				add={add}
				name={name}
				query={searchText}
				filtered={filter !== undefined}
				onClearFilters={() => setFilter(undefined)}
			/>
		);
	} else if (!hasItems) {
		content = (
			<BrowserEmpty add={add} title={emptyTitle} action={emptyAction} message={emptyMessage} />
		);
	} else {
		content = renderResults({
			layout,
			sorting,
			settled,
			items: current.items,
			pages: current.pages,
			selection: itemSelection,
			controls: { searchText, filter: filter ?? null },
		});
	}

	let floatingAction: ReactNode;
	if (selection !== undefined && (selectionActive || bulkRun.status !== undefined)) {
		floatingAction = (
			<BrowserSelectionBar
				key={identity}
				hasMore={hasMore}
				bulkRun={bulkRun}
				source={selection}
				selecting={selecting}
				knownMatching={knownMatching}
				safeAreaBottom={safeAreaBottom}
				selection={selecting.selection ?? emptySelection}
				controls={{ searchText, filter: filter ?? null }}
				loadedIds={current.items.map(({ entityId }) => entityId)}
			/>
		);
	} else if (compact && add && !empty) {
		floatingAction = (
			<button
				type="button"
				aria-keyshortcuts="A"
				aria-label={add.label}
				onClick={() => add.open()}
				style={{ bottom: Math.max(48, safeAreaBottom + 16) }}
				className="absolute right-8 z-20 flex size-14 items-center justify-center rounded-pill bg-accent shadow-raised"
			>
				<AppIcon size="xl" name="plus" className="text-accent-ink" />
			</button>
		);
	}

	return (
		<PluginScreenFrame
			title={name}
			titleIcon={icon}
			menuActions={actions}
			floatingAction={floatingAction}
			primaryAction={
				add &&
				!empty && (
					<Button shortcut="A" onClick={() => add.open()}>
						<AppIcon name="plus" />
						{add.label}
					</Button>
				)
			}
			barActions={
				canSearch &&
				!empty && (
					<ScreenBarButton
						ref={searchTrigger}
						onClick={() => setSearchOpen(true)}
						label={t(kernelMessage("sdk.browser.search-this-view"))}
					>
						<AppIcon size="lg" name="search" />
					</ScreenBarButton>
				)
			}
			actions={
				empty ? undefined : (
					<>
						{canSearch && searchField("w-full @2xl:w-60")}
						<SegmentedControl
							value={layout}
							options={layouts}
							onChange={setLayout}
							label={t(kernelMessage("sdk.browser.layout", { name }))}
						/>
					</>
				)
			}
			searchRow={
				searchOpen && canSearch ? (
					<>
						<ScreenBarButton
							onClick={closeSearch}
							label={t(kernelMessage("sdk.browser.exit-search"))}
						>
							<AppIcon size="lg" name="chevron-left" />
						</ScreenBarButton>
						{searchField("flex-1", true)}
					</>
				) : undefined
			}
			meta={
				<div
					role="status"
					className="flex h-10 items-center gap-2 text-label text-text-muted @2xl:text-body"
				>
					{initial || empty ? null : (
						<span>
							{viewResultLabel(t, formatters, {
								noun,
								hasMore,
								narrowed,
								total: knownMatching,
								loaded: current.items.length,
							})}
						</span>
					)}
					{selectedSort && !empty && (
						<span>
							{t(kernelMessage("sdk.browser.sorted-by", { sort: displayText(selectedSort.label) }))}
						</span>
					)}
					{hasMore && !unfiltered && count && (
						<BrowserCount
							count={count}
							key={identity}
							onTotal={setTotal}
							input={{ searchText, filter: filter ?? null }}
						/>
					)}
					<SyncCountLine populating={summary.populating} translating={summary.translating} />
					{state && transitioning && <span>{t(kernelMessage("sdk.browser.updating"))}</span>}
				</div>
			}
			viewOptions={
				empty
					? undefined
					: {
							open: optionsOpen,
							activeCount: filterCount,
							onOpenChange: setOptionsOpen,
							compactTitle: t(kernelMessage("sdk.browser.view-options")),
							content: (
								<>
									{compact && (
										<div className="mt-4 flex items-center justify-between gap-3">
											<span className="text-body text-text">
												{t(kernelMessage("sdk.browser.view-as"))}
											</span>
											<SegmentedControl
												value={layout}
												options={layouts}
												label={t(kernelMessage("sdk.browser.layout", { name }))}
												onChange={(next) => {
													setLayout(next);
													setOptionsOpen(false);
												}}
											/>
										</div>
									)}
									{sortChoices.length > 0 && (
										<div className="mt-4 flex flex-wrap items-center gap-2">
											<div className="min-w-0 flex-1 basis-48">
												<Select
													value={selectedSort?.key ?? ""}
													label={t(kernelMessage("sdk.browser.sort-by"))}
													choices={[
														{
															value: "",
															label:
																defaultSortLabel ?? t(kernelMessage("sdk.browser.default-order")),
														},
														...sortChoices.map(({ key, label }) => ({
															value: key,
															label: displayText(label),
														})),
													]}
													onChange={(key) => {
														if (key === (selectedSort?.key ?? "")) {
															return;
														}
														const choice = sortChoices.find((candidate) => candidate.key === key);
														setQueryControls({
															sort: choice ? `${choice.key}-${choice.defaultDirection}` : "",
														});
													}}
												/>
											</div>
											<Button
												type="button"
												variant="outline"
												disabled={selectedSort === undefined}
												aria-label={t(
													kernelMessage("sdk.browser.sort-direction", {
														direction: directionLabel,
													}),
												)}
												onClick={() => {
													if (selectedSort) {
														setQueryControls({
															sort: `${selectedSort.key}-${ascending ? "desc" : "asc"}`,
														});
													}
												}}
											>
												<AppIcon name={selectedSort ? directionIcon : "arrow-up-down"} />
												{directionLabel}
											</Button>
										</div>
									)}
									<FilterRules
										filter={filter}
										compact={compact}
										onChange={setFilter}
										fields={filterFields}
									/>
								</>
							),
						}
			}
		>
			<section
				aria-busy={result.isFetching}
				className={`@container grid w-full grid-cols-1 content-start gap-5 ${floatingAction === undefined ? "" : "pb-28"}`}
			>
				<FilterChips
					filter={filter}
					onChange={setFilter}
					fields={filterFields}
					onOpen={() => setOptionsOpen(true)}
				/>
				{renderSummary?.(listState)}
				{content}
				{!initial && result.isError && (
					<div
						role="alert"
						className="flex items-center justify-center gap-3 text-body text-danger"
					>
						<span>
							{t(
								kernelMessage(
									staleCollection ? "sdk.browser.collection-changed" : "sdk.browser.more-failed",
								),
							)}
						</span>
						<Button variant="ghost" onClick={staleCollection ? result.refetch : result.retry}>
							{t(
								kernelMessage(
									staleCollection ? "sdk.browser.reload-collection" : "common.action.try-again",
								),
							)}
						</Button>
					</div>
				)}
				{hasItems && result.hasNextPage && !result.isError && (
					<div className="flex w-full flex-col items-center gap-2.5 py-2 @2xl:py-7">
						<BrowserPagination
							disabled={result.isFetching}
							onLoadMore={result.fetchNextPage}
							isFetchingNextPage={result.isFetchingNextPage}
						/>
					</div>
				)}
			</section>
		</PluginScreenFrame>
	);
}

function BrowserCount({
	input,
	count,
	onTotal,
}: {
	readonly count: BrowserCountSource;
	readonly input: BrowserSelectionInput;
	readonly onTotal: (total: number | undefined) => void;
}) {
	const [query] = useState(() =>
		createRyotQuery<BrowserSelectionInput, number, Error>(({ client, input: selection }) =>
			count(client, selection),
		),
	);
	const result = useRyotQuery(query, input);
	const report = useEffectEvent((total: number | undefined) => onTotal(total));
	useEffect(() => report(result.data), [result.data]);
	return null;
}
