import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
	runHostGroup,
} from "#/host-services";

export const releaseNotesQuery = defineKernelQuery(
	({ hostServices }: KernelOperationContext<Record<string, never>>) =>
		runHostGroup(hostServices, "releaseNotes", (group) => group.list()),
);

export const unseenReleaseNotesQuery = defineKernelQuery(
	({ hostServices }: KernelOperationContext<Record<string, never>>) =>
		runHostGroup(hostServices, "releaseNotes", (group) => group.unseen()),
);

export const markReleaseNotesSeenMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<string>) =>
		runHostGroup(hostServices, "releaseNotes", (group) =>
			group.markSeen({ payload: { version: input } }),
		),
);
