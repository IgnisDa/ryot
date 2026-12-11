import { RyotClientError } from "@ryot-io/plugin-client-sdk";
import type { RyotQueryResult } from "@ryot-io/plugin-client-sdk/react";

const refetch = () => undefined;

export const rowsResult = (
	items: readonly unknown[],
	pageInfo: {
		readonly limit: number;
		readonly hasMore: boolean;
		readonly nextCursor: null | string;
	},
) => ({ items, pageInfo, type: "rows" as const });

export const pendingQueryResult = <Data>(): RyotQueryResult<Data> => ({
	refetch,
	error: null,
	isError: false,
	data: undefined,
	isPending: true,
	isSuccess: false,
	status: "pending",
	isFetching: false,
});

export const readyQueryResult = <Data>(data: Data): RyotQueryResult<Data> => ({
	data,
	refetch,
	error: null,
	isError: false,
	isSuccess: true,
	isPending: false,
	status: "success",
	isFetching: false,
});

export const errorQueryResult = <Data>(error: Error, data?: Data): RyotQueryResult<Data> => ({
	data,
	error,
	refetch,
	isError: true,
	status: "error",
	isPending: false,
	isSuccess: false,
	isFetching: false,
});

export const malformedQueryResult = <Data>() =>
	errorQueryResult<Data>(new RyotClientError({ reason: "malformed-result" }));

export const transportErrorQueryResult = <Data>() =>
	errorQueryResult<Data>(new RyotClientError({ reason: "transport" }));

/** Watch-day aggregates as an episodic activity recipe reads them, sources split from each day. */
export const watchDayResults = (items: readonly Record<string, unknown>[], hasMore = false) => {
	const pageInfo = { hasMore, limit: 1000, nextCursor: null };
	return {
		watchDays: { items, pageInfo, type: "aggregate" as const },
		watchDaySources: {
			pageInfo,
			type: "aggregate" as const,
			items: items.flatMap(({ day, episodeId, consumedOn }) =>
				Array.isArray(consumedOn)
					? consumedOn.map((source: unknown) => ({ day, source, episodeId, watches: 1 }))
					: [],
			),
		},
	};
};

/** The headline totals an episodic activity recipe aggregates over the given coverage rows. */
export const headlineTotals = (coverage: readonly Record<string, unknown>[]) => {
	const sum = (key: string) =>
		coverage.reduce((total, row) => total + (typeof row[key] === "number" ? row[key] : 0), 0);
	return {
		episodeTotal: sum("episodeTotal"),
		watchedTotal: sum("watchedTotal"),
		upcomingTotal: sum("upcomingTotal"),
	};
};
