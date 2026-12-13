import type { ContractRequest } from "@ryot-io/contract/client";
import type {
	TrackerPage,
	TrackerResult,
	TrackerWrite,
} from "@ryot-io/contract/modules/applications/trackers";
import { createRyotHostMutation, createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";
import { Clock, Effect } from "effect";

import { ApplicationsApi } from "#/api/applications";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";

import { keepTrackerDraft, readTrackerDrafts, type TrackerDraft } from "./records-storage";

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

export const trackerDraftsQuery = createRyotHostQuery<
	string,
	readonly TrackerDraft[],
	KernelHostServices,
	never
>(
	({ input, hostServices }) =>
		Effect.sync(() =>
			bestEffort([], (storage) => readTrackerDrafts(storage, hostServices.scope, input)),
		),
	{ cancelOnUnmount: true, hostServices: KernelHostServices },
);

export const keepTrackerDraftMutation = createRyotHostMutation<
	{ readonly entryId: string; readonly draft: null | TrackerDraft },
	void,
	KernelHostServices,
	never
>(
	({ input, hostServices }) =>
		Effect.flatMap(Clock.currentTimeMillis, (now) =>
			Effect.sync(() =>
				bestEffort(undefined, (storage) =>
					keepTrackerDraft(storage, hostServices.scope, input.entryId, input.draft, now),
				),
			),
		),
	{ hostServices: KernelHostServices },
);
