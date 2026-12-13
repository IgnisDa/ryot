import type { ContractRequest } from "@ryot-io/contract/client";
import type {
	TrackerPage,
	TrackerResult,
	TrackerWrite,
} from "@ryot-io/contract/modules/applications/trackers";
import { createRyotHostMutation, createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "effect";

import { ApplicationsApi } from "#/api/applications";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";

export type TrackerPageData = typeof TrackerPage.Type;
export type TrackerWriteInput = typeof TrackerWrite.Type;
export type TrackerWriteResult = typeof TrackerResult.Type;
export type TrackerRecordItem = TrackerPageData["items"][number];
export type TrackerRecordEntry = TrackerPageData["entries"][number];
export type TrackerPageInput = ContractRequest<"applications", "trackerPage">["query"];

export const trackerPageQuery = createRyotHostQuery<
	TrackerPageInput,
	TrackerPageData,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices }) =>
		hostServices.runtime.runSync(ApplicationsApi).trackerPage(hostServices.scope, { query: input }),
	{ cancelOnUnmount: true, hostServices: KernelHostServices },
);

export const writeTrackerMutation = createRyotHostMutation<
	TrackerWriteInput,
	TrackerWriteResult,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.writeTracker(hostServices.scope, { payload: input })
			.pipe(Effect.tap(() => client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);

export const trackerPageParam: number | undefined = undefined;

export const pageInput = (input: TrackerPageInput, offset: number | undefined) =>
	offset === undefined ? input : { ...input, offset };
