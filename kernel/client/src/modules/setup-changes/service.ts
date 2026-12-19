import { SubmissionExpired } from "@ryot-io/contract/errors";
import type { SetupChange } from "@ryot-io/contract/modules/applications/changes";
import {
	ApplicationActionUnavailable,
	ApplicationConflict,
	type ApplicationHomeState,
} from "@ryot-io/contract/modules/applications/schemas";
import { createRyotHostMutation } from "@ryot-io/plugin-client-sdk/react";
import { Context, Effect, Layer, Schema } from "effect";

import { ApplicationsApi } from "#/api/applications";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";

export type SetupChangeStatus = "failed" | "undone" | "offered" | "undoing" | "superseded";

type TrackedSetupChange = { readonly change: SetupChange; readonly status: SetupChangeStatus };

export const sameSetupChange = (left: SetupChange, right: SetupChange) =>
	left.revision === right.revision && left.applicationId === right.applicationId;

export class SetupChanges extends Context.Service<SetupChanges>()(
	"@ryot-io/kernel-client/modules/setup-changes/service/SetupChanges",
	{
		make: Effect.sync(() => {
			let current: null | TrackedSetupChange = null;
			const listeners = new Set<() => void>();
			const publish = (next: null | TrackedSetupChange) => {
				current = next;
				for (const listener of listeners) {
					listener();
				}
			};
			return {
				getSnapshot: () => current,
				track: (change: SetupChange, status: SetupChangeStatus) => publish({ change, status }),
				offer: (change: null | SetupChange) =>
					publish(change === null ? null : { change, status: "offered" }),
				subscribe: (listener: () => void) => {
					listeners.add(listener);
					return () => {
						listeners.delete(listener);
					};
				},
				dismiss: (change: SetupChange) => {
					if (current !== null && sameSetupChange(current.change, change)) {
						publish(null);
					}
				},
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

export const offerSetupChange = (hostServices: KernelHostServices, change: null | SetupChange) =>
	Effect.sync(() => hostServices.runtime.runSync(SetupChanges).offer(change));

export const revertFailure = ({ cause }: AuthenticatedApiError) => {
	if (
		Schema.is(ApplicationActionUnavailable)(cause) ||
		(Schema.is(ApplicationConflict)(cause) && cause.reason.code !== "submission-key-conflict")
	) {
		return "superseded" as const;
	}
	return Schema.is(SubmissionExpired)(cause) ? ("expired" as const) : ("unknown" as const);
};

export type RevertInput = {
	readonly change: SetupChange;
	readonly submittedAt: string;
	readonly idempotencyKey: string;
};

export const revertChangeMutation = createRyotHostMutation<
	RevertInput,
	ApplicationHomeState,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) => {
		const changes = hostServices.runtime.runSync(SetupChanges);
		const { change, submittedAt, idempotencyKey } = input;
		return Effect.sync(() => changes.track(change, "undoing")).pipe(
			Effect.andThen(
				hostServices.runtime
					.runSync(ApplicationsApi)
					.revertChange(hostServices.scope, {
						payload: {
							submittedAt,
							idempotencyKey,
							revision: change.revision,
							applicationId: change.applicationId,
						},
					}),
			),
			Effect.tap(() => client.mutationCompleted.refresh),
			Effect.tap(() => Effect.sync(() => changes.track(change, "undone"))),
			Effect.tapError((error) =>
				Effect.sync(() =>
					changes.track(change, revertFailure(error) === "superseded" ? "superseded" : "failed"),
				),
			),
		);
	},
	{ hostServices: KernelHostServices },
);
