import { messageReasonOf, SubmissionExpired } from "@ryot-io/contract/errors";
import {
	ApplicationActionUnavailable,
	ApplicationConflict,
} from "@ryot-io/contract/modules/applications/schemas";
import type { TrackerEdit, TrackerProposal } from "@ryot-io/contract/modules/applications/trackers";
import type { Message } from "@ryot-io/i18n/message";
import { Effect, Schema } from "effect";

import { ApplicationsApi } from "#/api/applications";
import { AuthenticatedApiError, isDemoOperationProtectedError } from "#/api/authenticated";
import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
} from "#/host-services";
import { demoProtectionMessage } from "#/modules/demo-protection";
import { offerSetupChange } from "#/modules/setup-changes/service";

export const trackersQuery = defineKernelQuery(({ hostServices }) =>
	hostServices.runtime.runSync(ApplicationsApi).trackers(hostServices.scope),
);

export const previewTrackerMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<TrackerEdit>) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.previewTracker(hostServices.scope, { payload: input }),
);

export const applyTrackerMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<typeof TrackerProposal.Type>) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.applyTracker(hostServices.scope, { payload: input })
			.pipe(
				Effect.tap(() => client.mutationCompleted.refresh),
				Effect.tap(({ change }) => offerSetupChange(hostServices, change)),
			),
);

export type TrackerEditFailure =
	| { readonly kind: "changed" }
	| { readonly kind: "expired" }
	| { readonly kind: "unknown" }
	| { readonly kind: "unavailable" }
	| { readonly reason: Message; readonly kind: "rejected" };

export const trackerEditFailure = (error: unknown): TrackerEditFailure => {
	if (isDemoOperationProtectedError(error)) {
		return { kind: "rejected", reason: demoProtectionMessage };
	}
	const cause = error instanceof AuthenticatedApiError ? error.cause : undefined;
	if (Schema.is(ApplicationConflict)(cause)) {
		return { kind: cause.reason.code === "application-stale" ? "changed" : "unknown" };
	}
	if (Schema.is(ApplicationActionUnavailable)(cause)) {
		return { kind: "unavailable" };
	}
	if (Schema.is(SubmissionExpired)(cause)) {
		return { kind: "expired" };
	}
	const reason = messageReasonOf(cause);
	return reason === undefined ? { kind: "unknown" } : { reason, kind: "rejected" };
};
