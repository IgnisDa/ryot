import {
	ApplicationConflict,
	type ApplicationHomeState,
	type ReplaceApplicationSelection,
} from "@ryot-io/contract/modules/applications/schemas";
import { createRyotHostMutation } from "@ryot-io/plugin-client-sdk/react";
import { Effect, Schema } from "effect";

import { ApplicationsApi } from "#/api/applications";
import { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";
import { offerSetupChange } from "#/modules/setup-changes/service";

export const editNavigationMutation = createRyotHostMutation<
	typeof ReplaceApplicationSelection.Type,
	ApplicationHomeState,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.replaceSelection(hostServices.scope, { payload: input })
			.pipe(
				Effect.tap(() => client.mutationCompleted.refresh),
				Effect.tap(({ latestChange }) => offerSetupChange(hostServices, latestChange)),
			),
	{ hostServices: KernelHostServices },
);

export const isNavigationConflict = (error: unknown) =>
	error instanceof AuthenticatedApiError &&
	Schema.is(ApplicationConflict)(error.cause) &&
	error.cause.reason.code === "application-stale";
