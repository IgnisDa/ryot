import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	paginationItems,
	type RyotQueryResult,
	useRyotInfiniteQuery,
	useRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import type { ImportRunList } from "@ryot-io/ryotql-recipes/import-runs";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import { createFileRoute } from "@tanstack/react-router";

import { ImportDataView, type ImportRunListState } from "#/modules/imports/import-data-view";
import { liveImportRun } from "#/modules/imports/run-presentation";
import type { ImportSourceItem } from "#/modules/imports/service";
import { importRunsQuery, importSourcesQuery } from "#/modules/imports/service";
import { importSourceNames } from "#/modules/imports/source-selection";
import { type ImportSourcePickerState, ImportStartWizard } from "#/modules/imports/start-wizard";
import { useIngestionCatalogRefresh } from "#/modules/plugins/catalog/provider";
import { SettingsFrame } from "#/modules/settings/settings-frame";
import { RUN_LIST_POLL_MS, useRunPolling } from "#/modules/ui/run/use-run-polling";
import { useSearchParamModal } from "#/modules/ui/search-param-modal";
import { useNowMs } from "#/modules/ui/use-now-ms";

const queryListState = (result: {
	readonly isPending: boolean;
	readonly hasNextPage: boolean;
	readonly pages: readonly ImportRunList[];
}): ImportRunListState => {
	if (result.pages.length === 0) {
		return result.isPending ? { status: "loading" } : { status: "failed" };
	}
	const runs = paginationItems(
		result.pages,
		(page) => page.items,
		(run) => run.id,
	);
	return runs.length === 0
		? { status: "empty" }
		: { runs, status: "ready", hasMore: result.hasNextPage };
};

const sourcePickerState = (
	result: RyotQueryResult<readonly ImportSourceItem[]>,
): ImportSourcePickerState => {
	if (result.data === undefined) {
		return result.isPending ? { status: "loading" } : { status: "failed" };
	}
	return result.data.length === 0 ? { status: "empty" } : { status: "ready", sources: result.data };
};

export const Route = createFileRoute("/_authenticated/settings/import-data/")({
	component: ImportDataRoute,
	validateSearch: (search) => ({
		start: search.start === true || search.start === "true" ? true : undefined,
	}),
});

function ImportDataRoute() {
	const t = useT();
	const navigate = Route.useNavigate();
	const { start } = Route.useSearch();
	const runs = useRyotInfiniteQuery(importRunsQuery, undefined, {
		initialPageParam: undefined,
		getNextPageParam: nextPageCursor,
		getPageInput: (_input, after: string | undefined) => after,
	});
	const sourceResult = useRyotQuery(importSourcesQuery);
	useIngestionCatalogRefresh(sourceResult.refetch);
	const nowMs = useNowMs(RUN_LIST_POLL_MS);
	const state = queryListState(runs);
	const sources = sourcePickerState(sourceResult);

	const wizard = useSearchParamModal({
		isOpen: start === true,
		onCompleted: () => undefined,
		open: () => void navigate({ search: { start: true } }),
		close: () => void navigate({ replace: true, search: { start: undefined } }),
	});

	useRunPolling({
		refresh: runs.refetch,
		intervalMs: RUN_LIST_POLL_MS,
		enabled: state.status === "ready" && liveImportRun(state.runs) !== undefined,
	});

	return (
		<SettingsFrame
			backFallbackHref="/settings"
			title={t(kernelMessage("client.settings.section.import-data"))}
		>
			<ImportDataView
				state={state}
				nowMs={nowMs}
				onRetry={runs.refetch}
				onStartImport={wizard.open}
				onShowOlder={runs.loadMore}
				isFetching={runs.isFetching}
				isFetchingNextPage={runs.isFetchingNextPage}
				sourceNames={importSourceNames(sourceResult.data ?? [], t)}
			/>
			{start === true && (
				<ImportStartWizard
					sources={sources}
					onClose={wizard.close}
					onStarted={wizard.markCompleted}
					onRetrySources={sourceResult.refetch}
				/>
			)}
		</SettingsFrame>
	);
}
