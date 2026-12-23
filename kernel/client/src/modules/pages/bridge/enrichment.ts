import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";
import type {
	PluginEnrichmentBridgeErrorReason,
	PluginEnrichmentOutcome,
	PluginEnrichmentRequest,
} from "@ryot-io/plugin-client-contract";
import { Effect } from "effect";

import {
	type AuthenticatedApi,
	bindAuthenticatedGroup,
	isReadOnlyFrameError,
} from "#/api/authenticated";
import { isDeclaredEnrichmentFailure } from "#/api/entities";
import type { ApiScope } from "#/api/scope";

import { hasPluginContributor, invalidRequest } from "./plugin-contributor";

const failureReason = (error: unknown): PluginEnrichmentBridgeErrorReason => {
	if (isReadOnlyFrameError(error)) {
		return "read-only-frame";
	}
	return isDeclaredEnrichmentFailure(error) ? "invalid-request" : "transport";
};

export const enrichmentOutcome = (
	api: AuthenticatedApi["Service"],
	scope: ApiScope,
	contributors: PreparedClientPage["identity"]["contributors"],
	request: PluginEnrichmentRequest,
): Effect.Effect<PluginEnrichmentOutcome> => {
	if (!hasPluginContributor(contributors, request.pluginId)) {
		return Effect.succeed(invalidRequest);
	}
	return bindAuthenticatedGroup(api, "entities")(scope, (group) =>
		group.requestEnrichment({
			params: { entityId: request.entityId },
			payload: { action: request.action, pluginId: request.pluginId, operation: request.operation },
		}),
	).pipe(
		Effect.match({
			onSuccess: (result) => ({ ...result, outcome: "success" }) as const,
			onFailure: (error) => ({ outcome: "failure", reason: failureReason(error) }) as const,
		}),
	);
};
