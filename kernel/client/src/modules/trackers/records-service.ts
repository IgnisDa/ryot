import type { ContractRequest } from "@ryot-io/contract/client";
import type {
	TrackerPage,
	TrackerResult,
	TrackerWrite,
} from "@ryot-io/contract/modules/applications/trackers";
import { Effect } from "effect";

import { ApplicationsApi } from "#/api/applications";
import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
} from "#/host-services";

import { keepTrackerDraft, readTrackerDrafts, type TrackerDraft } from "./records-storage";

export type TrackerPageData = typeof TrackerPage.Type;
export type TrackerWriteInput = typeof TrackerWrite.Type;
export type TrackerWriteResult = typeof TrackerResult.Type;
export type TrackerRecordItem = TrackerPageData["items"][number];
export type TrackerRecordEntry = TrackerPageData["entries"][number];
export type TrackerPageInput = ContractRequest<"applications", "trackerPage">["query"];

export const trackerPageQuery = defineKernelQuery(
	({ input, hostServices }: KernelOperationContext<TrackerPageInput>) =>
		hostServices.runtime.runSync(ApplicationsApi).trackerPage(hostServices.scope, { query: input }),
	{ cancelOnUnmount: true },
);

export const writeTrackerMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<TrackerWriteInput>) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.writeTracker(hostServices.scope, { payload: input })
			.pipe(Effect.tap(() => client.mutationCompleted.refresh)),
);

export const trackerPageParam: number | undefined = undefined;

export const pageInput = (input: TrackerPageInput, offset: number | undefined) =>
	offset === undefined ? input : { ...input, offset };

const deviceStorage = () => {
	try {
		return globalThis.localStorage;
	} catch {
		return undefined;
	}
};

const bestEffort = <A>(fallback: A, evaluate: (storage: Storage) => A) => {
	try {
		const storage = deviceStorage();
		return storage === undefined ? fallback : evaluate(storage);
	} catch {
		return fallback;
	}
};

export const trackerDraftsQuery = defineKernelQuery(
	({ input, hostServices }: KernelOperationContext<string>) =>
		Effect.sync(() =>
			bestEffort([], (storage) => readTrackerDrafts(storage, hostServices.scope, input)),
		),
	{ cancelOnUnmount: true },
);

export const keepTrackerDraftMutation = defineKernelMutation(
	({
		input,
		hostServices,
	}: KernelOperationContext<{ readonly entryId: string; readonly draft: null | TrackerDraft }>) =>
		Effect.sync(() =>
			bestEffort(false, (storage) =>
				keepTrackerDraft(storage, hostServices.scope, input.entryId, input.draft),
			),
		),
);
