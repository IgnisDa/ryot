import type { EditForms, PinAction } from "@ryot-io/contract/modules/applications/schemas";
import { Effect } from "effect";

import { ApplicationsApi } from "#/api/applications";
import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
} from "#/host-services";
import { offerSetupChange } from "#/modules/setup-changes/service";

export const arrangementQuery = defineKernelQuery(({ hostServices }) =>
	hostServices.runtime.runSync(ApplicationsApi).arrangement(hostServices.scope),
);
export const pinActionMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<typeof PinAction.Type>) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.pinAction(hostServices.scope, { payload: input })
			.pipe(
				Effect.tap(() => client.mutationCompleted.refresh),
				Effect.tap(({ latestChange }) => offerSetupChange(hostServices, latestChange)),
			),
);

export const editFormsMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<typeof EditForms.Type>) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.editForms(hostServices.scope, { payload: input })
			.pipe(
				Effect.tap(() => client.mutationCompleted.refresh),
				Effect.tap(({ latestChange }) => offerSetupChange(hostServices, latestChange)),
			),
);
