import type {
	HistoryPage,
	HistoryRequest,
	HistoryRow,
} from "@ryot-io/contract/modules/applications/history";
import { paginationItems, useRyotInfiniteQuery } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "effect";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import { defineKernelQuery, type KernelOperationContext, runHostGroup } from "#/host-services";

export type HistorySource = HistoryRow["source"];
export type HistoryInput = typeof HistoryRequest.Type;
type HistoryPageData = typeof HistoryPage.Type;

const historyPageQuery = defineKernelQuery(
	({ input, hostServices }: KernelOperationContext<HistoryInput>) =>
		runHostGroup(hostServices, "applications", (group) => group.history({ query: input })),
	{ cancelOnUnmount: true },
);

export const historyEntriesQuery = defineKernelQuery(
	({ input, hostServices }: KernelOperationContext<{ readonly keys: readonly string[] }>) => {
		const runApplications = bindAuthenticatedGroup(
			hostServices.runtime.runSync(AuthenticatedApi),
			"applications",
		);
		return Effect.forEach(
			input.keys,
			(key) =>
				runApplications(hostServices.scope, (group) => group.history({ query: { key } })).pipe(
					Effect.map((page) => page.entries.filter((row) => row.key === key).slice(0, 1)),
				),
			{ concurrency: 4 },
		).pipe(Effect.map((rows) => rows.flat()));
	},
	{ cancelOnUnmount: true },
);

const historyPageInput = (input: HistoryInput, cursor: string | undefined) =>
	cursor === undefined ? input : { ...input, cursor };

const nextHistoryCursor = (page: HistoryPageData) => page.nextCursor;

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
