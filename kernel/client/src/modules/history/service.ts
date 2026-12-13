import type {
	HistoryPage,
	HistoryRequest,
	HistoryRow,
} from "@ryot-io/contract/modules/applications/history";
import {
	createRyotHostQuery,
	paginationItems,
	useRyotInfiniteQuery,
} from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "effect";

import { ApplicationsApi } from "#/api/applications";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";

export type HistorySource = HistoryRow["source"];
export type HistoryInput = typeof HistoryRequest.Type;
export type HistoryPageData = typeof HistoryPage.Type;

export const historySources: readonly HistorySource[] = [
	"recorded",
	"imported",
	"calculated",
	"personal",
	"detached",
];

export const historyPageQuery = createRyotHostQuery<
	HistoryInput,
	HistoryPageData,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices }) =>
		hostServices.runtime.runSync(ApplicationsApi).history(hostServices.scope, { query: input }),
	{ cancelOnUnmount: true, hostServices: KernelHostServices },
);

export const historyEntriesQuery = createRyotHostQuery<
	{ readonly keys: readonly string[] },
	readonly HistoryRow[],
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices }) => {
		const api = hostServices.runtime.runSync(ApplicationsApi);
		return Effect.forEach(
			input.keys,
			(key) =>
				api
					.history(hostServices.scope, { query: { key } })
					.pipe(Effect.map((page) => page.entries.filter((row) => row.key === key).slice(0, 1))),
			{ concurrency: 4 },
		).pipe(Effect.map((rows) => rows.flat()));
	},
	{ cancelOnUnmount: true, hostServices: KernelHostServices },
);

export const historyPageInput = (input: HistoryInput, cursor: string | undefined) =>
	cursor === undefined ? input : { ...input, cursor };

export const nextHistoryCursor = (page: HistoryPageData) => page.nextCursor;

export function useHistoryPages(input: HistoryInput) {
	const query = useRyotInfiniteQuery(historyPageQuery, input, {
		initialPageParam: undefined,
		getPageInput: historyPageInput,
		getNextPageParam: nextHistoryCursor,
	});
	const rows = paginationItems(
		query.pages,
		(page) => page.entries,
		(row) => row.key,
	);
	return { rows, query };
}
