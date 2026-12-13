import type {
	HistoryPage,
	HistoryRequest,
	HistoryRow,
} from "@ryot-io/contract/modules/applications/history";
import { createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";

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

export const historyPageInput = (input: HistoryInput, cursor: string | undefined) =>
	cursor === undefined ? input : { ...input, cursor };

export const nextHistoryCursor = (page: HistoryPageData) => page.nextCursor;
