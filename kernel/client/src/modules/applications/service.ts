import type {
	ApplicationArrangement,
	ApplicationHomeState,
	ApplicationSummary,
	EditForms,
	EditLayout,
	PinAction,
} from "@ryot-io/contract/modules/applications/schemas";
import { createRyotHostMutation, createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "effect";

import { ApplicationsApi } from "#/api/applications";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";

export const arrangementQuery = createRyotHostQuery<
	void,
	typeof ApplicationArrangement.Type,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ hostServices }) =>
		hostServices.runtime.runSync(ApplicationsApi).arrangement(hostServices.scope),
	{ hostServices: KernelHostServices },
);
export const summaryQuery = createRyotHostQuery<
	{ readonly key: string },
	typeof ApplicationSummary.Type,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices }) =>
		hostServices.runtime.runSync(ApplicationsApi).summary(hostServices.scope, { query: input }),
	{ hostServices: KernelHostServices },
);

export const pinActionMutation = createRyotHostMutation<
	typeof PinAction.Type,
	ApplicationHomeState,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.pinAction(hostServices.scope, { payload: input })
			.pipe(Effect.tap(() => client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);

export const editFormsMutation = createRyotHostMutation<
	typeof EditForms.Type,
	ApplicationHomeState,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.editForms(hostServices.scope, { payload: input })
			.pipe(Effect.tap(() => client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);
export const editLayoutMutation = createRyotHostMutation<
	typeof EditLayout.Type,
	ApplicationHomeState,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.editLayout(hostServices.scope, { payload: input })
			.pipe(Effect.tap(() => client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);
