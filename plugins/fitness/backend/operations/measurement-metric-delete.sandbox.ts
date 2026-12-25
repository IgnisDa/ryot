import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EntityId } from "@ryot-io/plugin-kit/schema";

import { measurementMetricDeleteContract } from "../../shared/operation-contracts";
import { requireMeasurementMetrics } from "./measurement-readings";

export default defineOperation({
	name: "Delete measurement metric",
	contract: measurementMetricDeleteContract,
	public: {
		demoAccess: "protected",
		title: "Delete measurement metric",
		hints: { idempotent: false, destructive: true },
		description: "Permanently delete a measurement metric together with every reading of it.",
	},
	run: ({ metricId }, host) =>
		Effect.gen(function* () {
			yield* requireMeasurementMetrics([metricId], host.executeRyotql);
			return {
				output: {},
				changes: {
					entities: {
						deletes: [
							{ entityId: EntityId.make(metricId), entitySchemaSlug: "measurement-metric" },
						],
					},
				},
			};
		}),
});
