import { ReleaseNotesApi } from "#/api/release-notes";
import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
} from "#/host-services";

export const releaseNotesQuery = defineKernelQuery(
	({ hostServices }: KernelOperationContext<Record<string, never>>) =>
		hostServices.runtime.runSync(ReleaseNotesApi).list(hostServices.scope),
);

export const unseenReleaseNotesQuery = defineKernelQuery(
	({ hostServices }: KernelOperationContext<Record<string, never>>) =>
		hostServices.runtime.runSync(ReleaseNotesApi).unseen(hostServices.scope),
);

export const markReleaseNotesSeenMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<string>) =>
		hostServices.runtime
			.runSync(ReleaseNotesApi)
			.markSeen(hostServices.scope, { payload: { version: input } }),
);
