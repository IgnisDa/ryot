import type { SandboxProviderId } from "@ryot-io/contract/schema/brands";

import { defineKernelQuery, type KernelOperationContext } from "#/host-services";
import { ProviderAddService } from "#/modules/provider-add/service";

export const providerSearchOptionsQuery = defineKernelQuery(
	({ input, hostServices }: KernelOperationContext<SandboxProviderId>) =>
		hostServices.runtime.runSync(ProviderAddService).loadSearchOptions(hostServices.scope, input),
	{ cancelOnUnmount: true },
);
