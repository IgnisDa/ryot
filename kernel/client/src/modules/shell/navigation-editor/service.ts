import {
	ApplicationConflict,
	type ApplicationHomeState,
} from "@ryot-io/contract/modules/applications/schemas";
import { createRyotHostMutation } from "@ryot-io/plugin-client-sdk/react";
import { Effect, Schema } from "effect";

import { ApplicationsApi } from "#/api/applications";
import { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";

export type NavigationEdit = {
	readonly submittedAt: string;
	readonly idempotencyKey: string;
	readonly expectedRevision: number;
} & (
	| { readonly kind: "undo" }
	| { readonly kind: "select"; readonly selection: null | readonly string[] }
);

export const editNavigationMutation = createRyotHostMutation<
	NavigationEdit,
	ApplicationHomeState,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) => {
		const api = hostServices.runtime.runSync(ApplicationsApi);
		const submission = {
			submittedAt: input.submittedAt,
			idempotencyKey: input.idempotencyKey,
			expectedRevision: input.expectedRevision,
		};
		const command =
			input.kind === "select"
				? api.replaceSelection(hostServices.scope, {
						payload: { ...submission, selection: input.selection },
					})
				: api.undoHome(hostServices.scope, { payload: submission });
		return command.pipe(Effect.tap(() => client.mutationCompleted.refresh));
	},
	{ hostServices: KernelHostServices },
);

export const isNavigationConflict = (error: unknown) =>
	error instanceof AuthenticatedApiError &&
	Schema.is(ApplicationConflict)(error.cause) &&
	error.cause.reason.code === "application-stale";
