import { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import { EntityId, PluginId, UserId } from "@ryot-io/contract/schema/brands";
import { Effect, Schema } from "effect";

import {
	EntityPopulationTrigger,
	userPopulationRequest,
} from "#modules/entities/population-trigger";
import { EntitiesRepository } from "#modules/entities/repository";
import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { makeJobKind } from "#platform/jobs/queue";
import { registerJobHandler } from "#platform/jobs/worker";

/** A change set's `populationRequests`, queued in its transaction and asked for once it commits. */
export const PopulationRequestJob = makeJobKind("entity-population-requests", {
	maxAttempts: 3,
	payload: Schema.Struct({
		userId: UserId,
		pluginId: PluginId,
		lane: ExecutionLane,
		entityIds: Schema.Array(EntityId),
	}),
});

/**
 * Requests a full population of each listed entity of the plugin that has a provider and
 * whose related data was never populated.
 */
const runPopulationRequestJob = Effect.fn("PopulationRequestJob")(function* (
	payload: typeof PopulationRequestJob.payload.Type,
) {
	const trigger = yield* EntityPopulationTrigger;
	const accountUserId = yield* (yield* makeAccountAdmission).currentAccount(payload.userId);
	const entities = yield* (yield* EntitiesRepository).findRelatedUnpopulatedForUser({
		userId: payload.userId,
		entityIds: payload.entityIds,
	});
	yield* Effect.forEach(
		entities,
		({ owned, entity }) =>
			entity.externalId === null ||
			entity.providerId === null ||
			entity.entitySchemaPluginId !== payload.pluginId
				? Effect.void
				: userPopulationRequest({
						accountUserId,
						lane: payload.lane,
						entityId: entity.id,
						initiator: payload.userId,
						execution: { level: "full" },
						externalId: entity.externalId,
						providerId: entity.providerId,
						userId: owned ? payload.userId : null,
						entitySchemaSlug: entity.entitySchemaSlug,
						entitySchemaPluginId: entity.entitySchemaPluginId,
					}).pipe(Effect.flatMap(trigger.request)),
		{ discard: true },
	);
});

export const PopulationRequestJobLive = registerJobHandler(
	PopulationRequestJob,
	runPopulationRequestJob,
);
