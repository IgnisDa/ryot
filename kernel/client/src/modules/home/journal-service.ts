import type { Journal } from "@ryot-io/contract/modules/applications/history";
import { createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";

import { ApplicationsApi } from "#/api/applications";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";

export const journalQuery = createRyotHostQuery<
	void,
	Journal,
	KernelHostServices,
	AuthenticatedApiError
>(({ hostServices }) => hostServices.runtime.runSync(ApplicationsApi).journal(hostServices.scope), {
	cancelOnUnmount: true,
	hostServices: KernelHostServices,
});
