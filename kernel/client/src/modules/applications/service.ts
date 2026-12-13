import type {
	ApplicationArrangement,
	ApplicationSummary,
} from "@ryot-io/contract/modules/applications/schemas";
import { createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";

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
