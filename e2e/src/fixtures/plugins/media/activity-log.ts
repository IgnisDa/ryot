import type { JsonValue } from "@ryot-app/contract/schema/json";
import {
	mediaActivityLogRecipe,
	mediaActivityUpdateRecipe,
} from "@ryot-app/media-plugin/contracts/operation-recipes";
import type {
	MediaActivityLogInput,
	MediaActivityUpdateInput,
} from "@ryot-app/media-plugin/shared/media-activity-operations";
import { Effect } from "effect";

import type { Client } from "~/fixtures/kernel/auth";
import { getEntity } from "~/fixtures/kernel/entities";
import { invokeEncodedOperation, invokeOperation } from "~/fixtures/kernel/operations";
import { assertPresent } from "~/support/assertions";

export const logMediaActivity = (client: Client, input: MediaActivityLogInput) =>
	invokeOperation(client, mediaActivityLogRecipe, input, { idempotencyKey: input.submissionId });

export const updateMediaActivity = (client: Client, input: MediaActivityUpdateInput) =>
	invokeOperation(client, mediaActivityUpdateRecipe, input, { idempotencyKey: input.submissionId });

export const logMediaActivityUnchecked = (
	client: Client,
	submissionId: string,
	payload: JsonValue,
) =>
	invokeEncodedOperation(client, mediaActivityLogRecipe, payload, { idempotencyKey: submissionId });

export const mediaReferenceForEntity = (client: Client, entityId: string) =>
	Effect.gen(function* () {
		const entity = yield* getEntity(client, entityId);
		assertPresent(entity.entitySchemaPluginId, "Expected a plugin-owned media entity");
		return { kind: "local", pluginId: entity.entitySchemaPluginId } as const;
	});
