import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { BrowserNoMatches, CellValue, managedCellAssets } from "@ryot-io/plugin-client-sdk/browser";
import {
	FilterChips,
	FilterRules,
	useViewFilter,
	type ViewFilter,
} from "@ryot-io/plugin-client-sdk/filters";
import { PluginLink, usePageContext, useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import {
	createRyotQuery,
	ManagedAssetProvider,
	paginationItems,
	useDisplayText,
	useFormatters,
	useRyotInfiniteQuery,
	useRyotQuery,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame, viewResultLabel } from "@ryot-io/plugin-client-sdk/screen";
import { Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";
import { nextPageCursor } from "@ryot-io/plugin-kit/ryotql";
import type { DescribeResponse } from "@ryot-io/plugin-kit/ryotql";
import { EmptyState, LoadMoreButton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { DataTable, type DataTableColumn } from "@ryot-io/plugin-ui-sdk/table";
import { queryFilterFields } from "@ryot-io/ryotql-recipes/filters";
import {
	decodeResultsTableResult,
	ResultsTablePageInput,
	type ResultsTableResult,
} from "@ryot-io/ryotql-recipes/saved-views";
import { useState } from "react";

type TableItem = ResultsTableResult["items"][number];

type QueryInput = { readonly after: null | string; readonly filter: null | ViewFilter };

const rowLabel = (item: TableItem) => {
	for (const { value } of item.cells) {
		if (value.displayKind === "text") {
			const text = value.value;
			return (text !== null && typeof text === "object" && "length" in text ? text[0] : text) ?? "";
		}
	}
	return "";
};

const resultsTableColumns = (
	displayText: ReturnType<typeof useDisplayText>,
	declared: (typeof ResultsTablePageInput.Type)["settings"]["columns"],
): readonly DataTableColumn<TableItem>[] =>
	declared.map((column, index) => ({
		id: column.field,
		header: displayText(column.label),
		cell: (item: TableItem) => {
			const value = item.cells.find(({ key }) => key === column.field)?.value;
			const content =
				value === undefined ? null : (
					<CellValue value={value} monogram={displayText(rowLabel(item))} />
				);
			return index === 0 && item.entityId !== undefined ? (
				<PluginLink to={{ kind: "entity", entityId: item.entityId }}>{content}</PluginLink>
			) : (
				content
			);
		},
	}));

const controlsQuery = createRyotQuery<
	Pick<typeof ResultsTablePageInput.Type, "target" | "settings">,
	typeof DescribeResponse.Type.filter
>(({ input, client }) =>
	client.data
		.describe({
			kind: "savedView",
			query: input.settings.sourceName,
			reference: input.target.reference,
		})
		.pipe(Effect.map((description) => description.filter)),
);

const ResultsTable = ({ input }: { readonly input: typeof ResultsTablePageInput.Type }) => {
	const t = useT();
	const controls = useRyotQuery(controlsQuery, { target: input.target, settings: input.settings });
	if (controls.data === undefined) {
		return (
			<PluginScreenFrame
				title={input.view ? input.view.name : kernelMessage("renderer.results-table.title")}
			>
				{controls.error ? (
					<StatusMessage
						tone="error"
						action={{
							onClick: controls.refetch,
							label: t(kernelMessage("common.action.try-again")),
						}}
					>
						{t(kernelMessage("renderer.results-table.controls-failed"))}
					</StatusMessage>
				) : null}
			</PluginScreenFrame>
		);
	}
	return <ResultsTableContent input={input} fields={controls.data} />;
};
const ResultsTableContent = ({
	input,
	fields,
}: {
	readonly input: typeof ResultsTablePageInput.Type;
	readonly fields: typeof DescribeResponse.Type.filter;
}) => {
	const t = useT();
	const formatters = useFormatters();
	const displayText = useDisplayText();
	const viewTitle = input.view ? input.view.name : kernelMessage("renderer.results-table.title");
	const viewName = displayText(viewTitle);
	const viewIcon = input.view?.icon ?? "table";
	const { compact } = useRyotViewport();
	const [filtersOpen, setFiltersOpen] = useState(false);
	const filterFields = queryFilterFields(fields);
	const { filter, setFilter, activeCount } = useViewFilter(filterFields);
	const [query] = useState(() =>
		createRyotQuery<QueryInput, ResultsTableResult>(
			({ client, input: { after, filter: appliedFilter } }) =>
				client.data.execute(
					{
						source: {
							kind: "savedView",
							query: input.settings.sourceName,
							reference: input.target.reference,
						},
						...(appliedFilter === null ? {} : { filter: appliedFilter }),
						pages: {
							[input.settings.sourceName]: {
								limit: input.settings.pageSize,
								...(after === null ? {} : { after }),
							},
						},
					},
					(response) =>
						decodeResultsTableResult(response, input.settings.sourceName, input.settings),
				),
			{ cancelOnUnmount: true },
		),
	);
	const result = useRyotInfiniteQuery(
		query,
		{ filter: filter ?? null, reference: input.target.reference },
		{
			initialPageParam: null,
			getNextPageParam: nextPageCursor,
			getPageInput: (selection, after: null | string) => ({ after, filter: selection.filter }),
		},
	);
	const state = {
		pageInfo: result.data?.pageInfo ?? null,
		items: paginationItems(
			result.pages,
			(page) => page.items,
			(item) => item.key,
		),
	};

	const initial = state.pageInfo === null;
	const assets = state.items.flatMap((item) => managedCellAssets(item.cells));

	return (
		<ManagedAssetProvider assets={assets}>
			<PluginScreenFrame
				title={viewTitle}
				titleIcon={viewIcon}
				viewOptions={{
					activeCount,
					open: filtersOpen,
					onOpenChange: setFiltersOpen,
					compactTitle: t(kernelMessage("sdk.filters.title")),
					content: (
						<FilterRules
							filter={filter}
							compact={compact}
							onChange={setFilter}
							fields={filterFields}
						/>
					),
				}}
				meta={
					<>
						<p role="status" className="text-label text-text-muted @2xl:text-body">
							{viewResultLabel(t, formatters, {
								total: undefined,
								loaded: state.items.length,
								hasMore: state.pageInfo?.hasMore ?? false,
							})}
						</p>
						<FilterChips
							filter={filter}
							onChange={setFilter}
							fields={filterFields}
							onOpen={() => setFiltersOpen(true)}
						/>
					</>
				}
			>
				<section aria-busy={result.isFetching} className="@container grid gap-5">
					{initial && result.isPending && (
						<StatusMessage tone="pending">
							{t(kernelMessage("renderer.results-table.loading"))}
						</StatusMessage>
					)}
					{initial && result.isError && (
						<StatusMessage
							tone="error"
							action={{
								onClick: result.refetch,
								label: t(kernelMessage("common.action.try-again")),
							}}
						>
							{t(kernelMessage("renderer.results-table.unavailable"))}
						</StatusMessage>
					)}
					{!initial && state.items.length === 0 && filter !== undefined && (
						<BrowserNoMatches
							query=""
							filtered
							add={undefined}
							name={viewName}
							onClearFilters={() => setFilter(undefined)}
						/>
					)}
					{!initial && state.items.length === 0 && filter === undefined && (
						<EmptyState description={t(kernelMessage("renderer.results-table.empty"))} />
					)}
					{state.items.length > 0 && (
						<div className="w-full max-w-6xl">
							<DataTable
								data={state.items}
								getRowId={(item) => item.key}
								columns={resultsTableColumns(displayText, input.settings.columns)}
							/>
						</div>
					)}
					{!initial && result.isError && (
						<StatusMessage
							tone="error"
							action={{ onClick: result.retry, label: t(kernelMessage("common.action.try-again")) }}
						>
							{t(kernelMessage("sdk.browser.more-failed"))}
						</StatusMessage>
					)}
					{state.pageInfo?.hasMore && !result.isError && (
						<LoadMoreButton
							className="self-center"
							disabled={result.isFetching}
							onClick={result.fetchNextPage}
							isFetchingNextPage={result.isFetchingNextPage}
							label={t(kernelMessage("sdk.browser.load-more-results"))}
							loadingLabel={t(kernelMessage("sdk.browser.loading-more-results"))}
						/>
					)}
					{state.pageInfo !== null && !state.pageInfo.hasMore && state.items.length > 0 && (
						<p className="text-center text-label text-text-muted">
							{t(
								kernelMessage("sdk.browser.end-of-results", {
									name: viewName,
									count: state.items.length,
								}),
							)}
						</p>
					)}
				</section>
			</PluginScreenFrame>
		</ManagedAssetProvider>
	);
};

export default function ResultsTablePage() {
	const t = useT();
	const page = Schema.decodeUnknownResult(ResultsTablePageInput)(usePageContext());
	return Result.isFailure(page) ? (
		<PluginScreenFrame title={kernelMessage("renderer.results-table.title")}>
			<StatusMessage tone="error">{t(kernelMessage("renderer.view.invalid"))}</StatusMessage>
		</PluginScreenFrame>
	) : (
		<ResultsTable input={page.success} />
	);
}
