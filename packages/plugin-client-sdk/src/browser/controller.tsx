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
	useValueChange,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { isEnrichmentActive, SyncCountLine } from "@ryot-io/plugin-ui-sdk/sync";
import type { BrowseSortChoice } from "@ryot-io/ryotql-recipes/browse";
import { activeRuleCount } from "@ryot-io/ryotql-recipes/filters";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import type { Effect } from "effect";
import { type ReactNode, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import type { RyotShareRequest } from "../client/adapter";
import type { RyotClient } from "../client/client";
import { FilterChips, type ViewFilterField } from "../filters";
import { useDisplayText } from "../i18n/messages";
import { usePageShortcut, useRyotViewport } from "../navigation/routing";
import { PluginScreenFrame, viewLayoutOptions, viewResultLabel } from "../plugin-screen";
import { createRyotQuery, type RyotQuery } from "../queries/definitions";
import { useRyotQuery } from "../queries/hooks";
import { useShare } from "../queries/host-screen";
import { paginationItems } from "../queries/pagination";
import { useRyotInfiniteQuery } from "../queries/pagination-hook";
import { useEntityRefresh } from "../refresh/entity-hooks";
import type { EntitySettle } from "../refresh/settle";
import { useBulkRun } from "./bulk-run";
import { useBrowserControls } from "./controls";
import { emptySelection, useEntitySelection } from "./selection";
import {
	BrowserSelectionBar,
	type BrowserSelectionInput,
	type BrowserSelectionSource,
} from "./selection-bar";
import { type BrowserSorting, selectedSorting, useBrowserSorting } from "./sorting";
import {
	type AddAction,
	BrowserEmpty,
	BrowserInlineError,
	BrowserNoMatches,
	BrowserPagination,
} from "./states";
import { BrowserViewOptions } from "./view-options";

export type BrowserCountSource = (
	client: RyotClient,
	input: BrowserSelectionInput,
) => Effect.Effect<number, Error>;

export type BrowserQueryInput = BrowserSelectionInput & {
	readonly sortChoice: string;
	readonly cursor: null | string;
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
	const { compact, safeAreaBottom } = useRyotViewport();
	const {
		setSort,
		controls,
		identity,
		setFilter,
		setLayout,
		draftSearch,
		commitSearch,
		setDraftSearch,
		publishPending,
	} = useBrowserControls({
		canSearch,
		identityKey,
		sortChoices,
		filterFields,
		defaultLayout,
		layouts: availableLayouts,
	});
	const { layout, filter, sort: sortChoice, search: searchText } = controls;
	const currentSort = selectedSorting(sortChoices, sortChoice);
	const filterCount = activeRuleCount(filter);
	const [total, setTotal] = useState<number>();
	const [searchOpen, setSearchOpen] = useState(false);
	const [optionsOpen, setOptionsOpen] = useState(false);
	const searchInput = useRef<HTMLInputElement>(null);
	const searchTrigger = useRef<HTMLButtonElement>(null);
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
						pages: result.pages,
						pageInfo: result.data.pageInfo,
						items: paginationItems(
							result.pages,
							(page) => page.items,
							(item) => item.entityId,
						),
					},
		[result.pages, result.data],
	);
	useValueChange(identity, () => {
		setTotal(undefined);
	});
	const publishLoaded = useEffectEvent(publishPending);
	useEffect(() => {
		if (state !== undefined) {
			publishLoaded(identity);
		}
	}, [identity, state]);

	const narrowed = searchText !== "" || filter !== undefined;
	const unfiltered = !narrowed && knownTotal !== undefined;
	const current = state ?? { items: [], pages: [], pageInfo: null };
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
		blocked: initial || result.isFetching,
	});

	const closeSearch = () => {
		setSearchOpen(false);
		searchTrigger.current?.focus();
	};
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
			onSubmit={commitSearch}
			onChange={setDraftSearch}
			label={t(kernelMessage("sdk.browser.search-view", { name }))}
		/>
	);
	const sorting = useBrowserSorting({
		onSort: setSort,
		sort: sortChoice,
		current: currentSort,
		choices: sortChoices,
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
			viewOptions={
				empty
					? undefined
					: {
							open: optionsOpen,
							activeCount: filterCount,
							onOpenChange: setOptionsOpen,
							compactTitle: t(kernelMessage("sdk.browser.view-options")),
							content: (
								<BrowserViewOptions
									name={name}
									layout={layout}
									filter={filter}
									onSort={setSort}
									compact={compact}
									layouts={layouts}
									onFilter={setFilter}
									current={currentSort}
									sortChoices={sortChoices}
									filterFields={filterFields}
									defaultSortLabel={defaultSortLabel}
									onLayout={(next) => {
										setLayout(next);
										setOptionsOpen(false);
									}}
								/>
							),
						}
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
					{currentSort && !empty && (
						<span>
							{t(
								kernelMessage("sdk.browser.sorted-by", {
									sort: displayText(currentSort.choice.label),
								}),
							)}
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
				</div>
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
