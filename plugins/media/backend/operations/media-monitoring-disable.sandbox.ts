import { existingEntity } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EntityId } from "@ryot-io/plugin-kit/schema";

import { mediaMonitoringDisableContract } from "../../shared/operation-contracts";
import {
	alignedMediaMonitoringResults,
	queryMediaMonitoringTargets,
} from "./media-monitoring-shared";

export default defineOperation({
	name: "Disable media monitoring",
	contract: mediaMonitoringDisableContract,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Stop monitoring titles",
		hints: { idempotent: true, destructive: true },
		description:
			"Remove monitoring from provider-backed titles while retaining their library membership and personal history.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			const targets = yield* queryMediaMonitoringTargets(input.entityIds, host.executeRyotql);
			const deletes = targets.flatMap(({ entityId, monitoringLibraryId }) =>
				monitoringLibraryId
					? [
							{
								relationshipSchemaSlug: "media-monitoring",
								source: existingEntity(EntityId.make(entityId)),
								target: existingEntity(EntityId.make(monitoringLibraryId)),
							},
						]
					: [],
			);
			const output = {
				results: alignedMediaMonitoringResults(input.entityIds, targets, () => false),
			};
			return deletes.length === 0
				? { output }
				: { output, changes: { relationships: { deletes } } };
		}),
});
