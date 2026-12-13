import { AuthRateLimited } from "@ryot-io/contract/auth-middleware";
import {
	ApplicationActionUnavailable,
	ApplicationConflict,
	type CaptureAnswers,
} from "@ryot-io/contract/modules/applications/schemas";
import {
	PluginConflictError,
	PluginInvocationError,
	PluginNotFoundError,
	PluginOperationRejected,
	PluginRequestError,
} from "@ryot-io/contract/modules/plugins/schemas";
import { pluginPackageSegments } from "@ryot-io/contract/schema/brands";
import { EntitlementRequired } from "@ryot-io/contract/schema/entitlement";
import { IsoUtcString } from "@ryot-io/contract/schema/utils";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import type {
	PluginOperationBridgeErrorReason,
	PluginOperationOutcome,
	PluginOperationRequest,
} from "@ryot-io/plugin-client-contract";
import { Context, Effect, Layer, Schema } from "effect";

import { isDemoOperationProtectedError, isReadOnlyFrameError } from "#/api/authenticated";
import { PluginsApi } from "#/api/plugins";
import type { ApiScope } from "#/api/scope";
import { demoProtectionMessage } from "#/modules/demo-protection";

const isDeclaredFailure = Schema.is(
	Schema.Union([
		AuthRateLimited,
		ApplicationActionUnavailable,
		ApplicationConflict,
		AuthUnauthorized,
		PluginConflictError,
		PluginRequestError,
		PluginNotFoundError,
		PluginInvocationError,
	]),
);

const isOperationRejected = Schema.is(PluginOperationRejected);

const isStaleRevision = (cause: unknown) =>
	Schema.is(PluginConflictError)(cause) && cause.reason.code === "source-revision-stale";

export type PluginOperationDispatchOutcome =
	PluginOperationOutcome | { readonly outcome: "stale-session" };

export class PluginOperationsService extends Context.Service<PluginOperationsService>()(
	"@ryot-io/kernel-client/modules/pages/bridge/operations/PluginOperationsService",
	{
		make: Effect.gen(function* () {
			const api = yield* PluginsApi;
			const invoke = Effect.fn("PluginOperationsService.invoke")(function* (invocation: {
				readonly scope: ApiScope;
				readonly contentHash: string;
				readonly capture?: CaptureAnswers;
				readonly request: PluginOperationRequest;
			}) {
				const { capture, request } = invocation;
				if (capture && (!request.idempotencyKey || !request.submittedAt)) {
					return { outcome: "failure", reason: "operation-failed" } as const;
				}
				const operation =
					capture && request.idempotencyKey && request.submittedAt
						? api.captureOperation(invocation.scope, {
								payload: {
									capture,
									input: request.input,
									packageId: request.packageId,
									contentHash: invocation.contentHash,
									operationSlug: request.operationSlug,
									idempotencyKey: request.idempotencyKey,
									submittedAt: IsoUtcString.make(request.submittedAt),
								},
							})
						: api.invoke(invocation.scope, {
								params: {
									operationSlug: invocation.request.operationSlug,
									...pluginPackageSegments(invocation.request.packageId),
								},
								payload: {
									payload: invocation.request.input,
									contentHash: invocation.contentHash,
									...(invocation.request.idempotencyKey === undefined
										? {}
										: { idempotencyKey: invocation.request.idempotencyKey }),
									...(invocation.request.submittedAt === undefined
										? {}
										: { submittedAt: IsoUtcString.make(invocation.request.submittedAt) }),
								},
							});
				const outcome = yield* operation.pipe(
					Effect.match({
						onSuccess: (response) =>
							({
								outcome: "success",
								value: response.result,
								committed: response.committed,
							}) as const,
						onFailure: (error) => {
							if (isReadOnlyFrameError(error)) {
								return { outcome: "failure", reason: "read-only-frame" } as const;
							}
							if (error.cause instanceof EntitlementRequired) {
								return { outcome: "failure", reason: "entitlement-required" } as const;
							}
							if (isStaleRevision(error.cause)) {
								return { outcome: "stale-session" } as const;
							}
							if (
								Schema.is(PluginConflictError)(error.cause) &&
								error.cause.reason.code === "changes-conflict"
							) {
								return {
									outcome: "failure",
									reason: "changes-conflict",
									conflict: error.cause.reason.conflict,
								} as const;
							}
							if (isOperationRejected(error.cause) || isDemoOperationProtectedError(error)) {
								return {
									outcome: "failure",
									reason: "operation-rejected",
									message: isOperationRejected(error.cause)
										? error.cause.reason
										: demoProtectionMessage,
								} as const;
							}
							const reason = (
								isDeclaredFailure(error.cause) ? "operation-failed" : "transport"
							) satisfies PluginOperationBridgeErrorReason;
							return { reason, outcome: "failure" } as const;
						},
					}),
				);
				return outcome satisfies PluginOperationDispatchOutcome;
			});

			return { invoke };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
