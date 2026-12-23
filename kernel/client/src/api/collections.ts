import { AuthRateLimited } from "@ryot-io/contract/auth-middleware";
import {
	CollectionBadRequest,
	CollectionConflict,
	CollectionNotFound,
} from "@ryot-io/contract/modules/collections/schemas";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import type { PluginCollectionRequest } from "@ryot-io/plugin-client-contract";
import { Effect, Schema } from "effect";

import {
	type AuthenticatedApi,
	AuthenticatedApiError,
	bindAuthenticatedGroup,
	isReadOnlyFrameError,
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
): "transport" | "read-only-frame" | "collection-stale" | "collection-failed" => {
	if (isReadOnlyFrameError(error)) {
		return "read-only-frame";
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
	api: AuthenticatedApi["Service"],
	scope: ApiScope,
	request: PluginCollectionRequest,
) =>
	bindAuthenticatedGroup(api, "collections")(scope, (group) =>
		Effect.gen(function* () {
			if (request.action === "create") {
				return yield* group.create({ payload: request.input });
			}
			if (request.action === "upsert-membership") {
				return yield* group.createMembership({ payload: request.input });
			}
			if (request.action === "remove-membership") {
				return yield* group.deleteMembership({ payload: request.input });
			}
			return yield* group.reorderMembership({ payload: request.input });
		}),
	);
