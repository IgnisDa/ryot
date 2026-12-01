import { RyotClientError } from "@ryot-app/plugin-client-sdk";
import type { RyotQueryResult } from "@ryot-app/plugin-client-sdk/react";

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
