import { AuthRateLimited } from "@ryot-io/contract/auth-middleware";
import type { ContractRequest } from "@ryot-io/contract/client";
import {
	CollectionBadRequest,
	CollectionConflict,
	CollectionNotFound,
} from "@ryot-io/contract/modules/collections/schemas";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import type { PluginCollectionRequest } from "@ryot-io/plugin-client-contract";
import { Context, Effect, Layer, Schema } from "effect";

import {
	AuthenticatedApi,
	AuthenticatedApiError,
	isPageWriteAccessRequiredError,
} from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";

const isDeclaredFailure = Schema.is(
	Schema.Union([
		AuthRateLimited,
		AuthUnauthorized,
		CollectionBadRequest,
		CollectionConflict,
		CollectionNotFound,
	]),
);

export const classifyCollectionFailure = (
	error: unknown,
): "transport" | "collection-stale" | "collection-failed" | "page-write-access-required" => {
	if (isPageWriteAccessRequiredError(error)) {
		return "page-write-access-required";
	}
	if (!(error instanceof AuthenticatedApiError) || !isDeclaredFailure(error.cause)) {
		return "transport";
	}
	if (error.cause instanceof CollectionConflict) {
		return "collection-stale";
	}
	return "collection-failed";
};

export const mutateCollection = (
	api: CollectionsApi["Service"],
	scope: ApiScope,
	request: PluginCollectionRequest,
) =>
	Effect.gen(function* () {
		if (request.action === "create") {
			return yield* api.create(scope, { payload: request.input });
		}
		if (request.action === "upsert-membership") {
			return yield* api.createMembership(scope, { payload: request.input });
		}
		if (request.action === "remove-membership") {
			return yield* api.deleteMembership(scope, { payload: request.input });
		}
		return yield* api.reorderMembership(scope, { payload: request.input });
	});

export class CollectionsApi extends Context.Service<CollectionsApi>()(
	"@ryot-io/kernel-client/api/collections/CollectionsApi",
	{
		make: Effect.gen(function* () {
			const api = yield* AuthenticatedApi;
			return {
				create: (scope: ApiScope, request: ContractRequest<"collections", "create">) =>
					api.run(scope, (client) => client.collections.create(request)),
				update: (scope: ApiScope, request: ContractRequest<"collections", "update">) =>
					api.run(scope, (client) => client.collections.update(request)),
				delete: (scope: ApiScope, request: ContractRequest<"collections", "delete">) =>
					api.run(scope, (client) => client.collections.delete(request)),
				createMembership: (
					scope: ApiScope,
					request: ContractRequest<"collections", "createMembership">,
				) => api.run(scope, (client) => client.collections.createMembership(request)),
				deleteMembership: (
					scope: ApiScope,
					request: ContractRequest<"collections", "deleteMembership">,
				) => api.run(scope, (client) => client.collections.deleteMembership(request)),
				reorderMembership: (
					scope: ApiScope,
					request: ContractRequest<"collections", "reorderMembership">,
				) => api.run(scope, (client) => client.collections.reorderMembership(request)),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
