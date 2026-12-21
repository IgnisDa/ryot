import {
	ApplicationConflict,
	type ReplaceApplicationSelection,
} from "@ryot-io/contract/modules/applications/schemas";
import { Effect, Schema } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { defineKernelMutation, type KernelOperationContext, runHostGroup } from "#/host-services";
import { offerSetupChange } from "#/modules/setup-changes/service";

export const editNavigationMutation = defineKernelMutation(
	({
		input,
		client,
		hostServices,
	}: KernelOperationContext<typeof ReplaceApplicationSelection.Type>) =>
		runHostGroup(hostServices, "applications", (group) =>
			group.replaceSelection({ payload: input }),
		).pipe(
			Effect.tap(() => client.mutationCompleted.refresh),
			Effect.tap(({ latestChange }) => offerSetupChange(hostServices, latestChange)),
		),
);

export const isNavigationConflict = (error: unknown) =>
	error instanceof AuthenticatedApiError &&
	Schema.is(ApplicationConflict)(error.cause) &&
	error.cause.reason.code === "application-stale";
