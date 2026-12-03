import { existingEntity } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { EntityId } from "@ryot-app/plugin-kit/schema";

import {
	MediaMonitoringDisableInput,
	MediaMonitoringOutput,
} from "../../shared/media-monitoring-operations";
import {
	alignedMediaMonitoringResults,
	queryMediaMonitoringTargets,
} from "./media-monitoring-shared";

export default defineOperation({
	output: MediaMonitoringOutput,
	name: "Disable media monitoring",
	slug: "media-monitoring-disable",
	input: MediaMonitoringDisableInput,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Stop monitoring titles",
		hints: { readOnly: false, idempotent: true, destructive: true },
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
