import type { EntityEditorSaveRequest } from "@ryot-io/contract/modules/entities/editor";
import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";
import type {
	PluginEntitySaveBridgeErrorReason,
	PluginEntitySaveOutcome,
} from "@ryot-io/plugin-client-contract";
import { Context, Effect, Layer } from "effect";

import { isDemoOperationProtectedError, isPageWriteAccessRequiredError } from "#/api/authenticated";
import { EntitiesApi, isDeclaredEntitySaveFailure } from "#/api/entities";
import type { ApiScope } from "#/api/scope";

import { hasPluginContributor, invalidRequest } from "./plugin-contributor";

const failureReason = (error: unknown): PluginEntitySaveBridgeErrorReason => {
	if (isPageWriteAccessRequiredError(error)) {
		return "page-write-access-required";
	}
	return isDeclaredEntitySaveFailure(error) || isDemoOperationProtectedError(error)
		? "entity-save-failed"
		: "transport";
};

export class PluginEntitySaves extends Context.Service<PluginEntitySaves>()(
	"@ryot-io/kernel-client/modules/pages/bridge/entity-saves/PluginEntitySaves",
	{
		make: Effect.gen(function* () {
			const api = yield* EntitiesApi;
			const outcome = (
				scope: ApiScope,
				contributors: PreparedClientPage["identity"]["contributors"],
				request: EntityEditorSaveRequest,
			): Effect.Effect<PluginEntitySaveOutcome> => {
				const owner = request.submission.entitySchema.owner;
				if (owner.kind !== "plugin" || !hasPluginContributor(contributors, owner.pluginId)) {
					return Effect.succeed(invalidRequest);
				}
				return api
					.saveEditor(scope, { payload: request })
					.pipe(
						Effect.match({
							onSuccess: (result) => ({ outcome: "success", output: result.output }) as const,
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
