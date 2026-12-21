import type { EditForms, PinAction } from "@ryot-io/contract/modules/applications/schemas";
import { Effect } from "effect";

import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
	runHostGroup,
} from "#/host-services";
import { offerSetupChange } from "#/modules/setup-changes/service";

export const arrangementQuery = defineKernelQuery(({ hostServices }) =>
	runHostGroup(hostServices, "applications", (group) => group.arrangement()),
);
export const pinActionMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<typeof PinAction.Type>) =>
		runHostGroup(hostServices, "applications", (group) => group.pinAction({ payload: input })).pipe(
			Effect.tap(() => client.mutationCompleted.refresh),
			Effect.tap(({ latestChange }) => offerSetupChange(hostServices, latestChange)),
		),
);

export const editFormsMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<typeof EditForms.Type>) =>
		runHostGroup(hostServices, "applications", (group) => group.editForms({ payload: input })).pipe(
			Effect.tap(() => client.mutationCompleted.refresh),
			Effect.tap(({ latestChange }) => offerSetupChange(hostServices, latestChange)),
		),
);
