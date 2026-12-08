import type { ContractSuccess } from "@ryot-io/contract/client";
import { createRyotHostMutation, createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";

import type { AuthenticatedApiError } from "#/api/authenticated";
import { ReleaseNotesApi } from "#/api/release-notes";
import { KernelHostServices } from "#/host-services";

export const releaseNotesQuery = createRyotHostQuery<
	Record<string, never>,
	ContractSuccess<"releaseNotes", "list">,
	KernelHostServices,
	AuthenticatedApiError
>(({ hostServices }) => hostServices.runtime.runSync(ReleaseNotesApi).list(hostServices.scope), {
	hostServices: KernelHostServices,
});

export const unseenReleaseNotesQuery = createRyotHostQuery<
	Record<string, never>,
	ContractSuccess<"releaseNotes", "unseen">,
	KernelHostServices,
	AuthenticatedApiError
>(({ hostServices }) => hostServices.runtime.runSync(ReleaseNotesApi).unseen(hostServices.scope), {
	hostServices: KernelHostServices,
});

export const markReleaseNotesSeenMutation = createRyotHostMutation<
	string,
	void,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices }) =>
		hostServices.runtime
			.runSync(ReleaseNotesApi)
			.markSeen(hostServices.scope, { payload: { version: input } }),
	{ hostServices: KernelHostServices },
);
