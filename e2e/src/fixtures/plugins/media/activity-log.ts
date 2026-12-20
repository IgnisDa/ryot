import { mediaActivityLogContract } from "@ryot-io/media-plugin/contracts/operation-contracts";
import type { MediaActivityLogInput } from "@ryot-io/media-plugin/shared/media-activity-operations";
import { Effect } from "effect";

import type { Client } from "~/fixtures/kernel/auth";
import { getEntity } from "~/fixtures/kernel/entities";
import { invokeOperation } from "~/fixtures/kernel/operations";
import { assertPresent } from "~/support/assertions";

export const logMediaActivity = (client: Client, input: MediaActivityLogInput) =>
	invokeOperation(client, mediaActivityLogContract, input, { idempotencyKey: input.submissionId });

export const mediaReferenceForEntity = (client: Client, entityId: string) =>
	Effect.gen(function* () {
		const entity = yield* getEntity(client, entityId);
		assertPresent(entity.entitySchemaPluginId, "Expected a plugin-owned media entity");
		return { kind: "local", pluginId: entity.entitySchemaPluginId } as const;
	});
