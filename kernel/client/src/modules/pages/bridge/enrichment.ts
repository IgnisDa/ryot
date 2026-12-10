import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";
import type {
	PluginEnrichmentBridgeErrorReason,
	PluginEnrichmentOutcome,
	PluginEnrichmentRequest,
} from "@ryot-io/plugin-client-contract";
import { Context, Effect, Layer } from "effect";

import { isPageWriteAccessRequiredError } from "#/api/authenticated";
import { EntitiesApi, isDeclaredEnrichmentFailure } from "#/api/entities";
import type { ApiScope } from "#/api/scope";

import { hasPluginContributor, invalidRequest } from "./plugin-contributor";

const failureReason = (error: unknown): PluginEnrichmentBridgeErrorReason => {
	if (isPageWriteAccessRequiredError(error)) {
		return "page-write-access-required";
	}
	return isDeclaredEnrichmentFailure(error) ? "invalid-request" : "transport";
};

export class PluginEnrichment extends Context.Service<PluginEnrichment>()(
	"@ryot-io/kernel-client/modules/pages/bridge/enrichment/PluginEnrichment",
	{
		make: Effect.gen(function* () {
			const api = yield* EntitiesApi;
			const outcome = (
				scope: ApiScope,
				contributors: PreparedClientPage["identity"]["contributors"],
				request: PluginEnrichmentRequest,
			): Effect.Effect<PluginEnrichmentOutcome> => {
				if (!hasPluginContributor(contributors, request.pluginId)) {
					return Effect.succeed(invalidRequest);
				}
				return api
					.requestEnrichment(scope, {
						params: { entityId: request.entityId },
						payload: {
							action: request.action,
							pluginId: request.pluginId,
							operation: request.operation,
						},
					})
					.pipe(
						Effect.match({
							onSuccess: (result) => ({ ...result, outcome: "success" }) as const,
							onFailure: (error) => ({ outcome: "failure", reason: failureReason(error) }) as const,
						}),
					);
			};
			return { outcome };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
