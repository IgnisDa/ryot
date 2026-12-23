import type { EntityEditorSaveRequest } from "@ryot-io/contract/modules/entities/editor";
import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";
import type {
	PluginEntitySaveBridgeErrorReason,
	PluginEntitySaveOutcome,
} from "@ryot-io/plugin-client-contract";
import { Effect } from "effect";

import {
	type AuthenticatedApi,
	bindAuthenticatedGroup,
	isDemoOperationProtectedError,
	isReadOnlyFrameError,
} from "#/api/authenticated";
import { isDeclaredEntitySaveFailure } from "#/api/entities";
import type { ApiScope } from "#/api/scope";

import { hasPluginContributor, invalidRequest } from "./plugin-contributor";

const failureReason = (error: unknown): PluginEntitySaveBridgeErrorReason => {
	if (isReadOnlyFrameError(error)) {
		return "read-only-frame";
	}
	return isDeclaredEntitySaveFailure(error) || isDemoOperationProtectedError(error)
		? "entity-save-failed"
		: "transport";
};

export const entitySaveOutcome = (
	api: AuthenticatedApi["Service"],
	scope: ApiScope,
	contributors: PreparedClientPage["identity"]["contributors"],
	request: EntityEditorSaveRequest,
): Effect.Effect<PluginEntitySaveOutcome> => {
	const owner = request.submission.entitySchema.owner;
	if (owner.kind !== "plugin" || !hasPluginContributor(contributors, owner.pluginId)) {
		return Effect.succeed(invalidRequest);
	}
	return bindAuthenticatedGroup(api, "entities")(scope, (group) =>
		group.saveEditor({ payload: request }),
	).pipe(
		Effect.match({
			onSuccess: (result) => ({ outcome: "success", output: result.output }) as const,
			onFailure: (error) => ({ outcome: "failure", reason: failureReason(error) }) as const,
		}),
	);
};
