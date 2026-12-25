import { entityUpdateTarget } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation, reject } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { measurementMetricKey, measurementMetricUnit } from "../../shared/measurement-metrics";
import { measurementMetricProperties } from "../../shared/measurement-properties";
import { catalogMessage } from "../../shared/messages.generated";
import { measurementMetricUpdateContract } from "../../shared/operation-contracts";
import { requireFreeMetricKey, storedMeasurementMetrics } from "./measurement-readings";

export default defineOperation({
	name: "Update measurement metric",
	contract: measurementMetricUpdateContract,
	public: {
		demoAccess: "protected",
		title: "Update measurement metric",
		hints: { idempotent: true, destructive: false },
		description:
			"Rename a measurement metric or change its unit. Recorded values keep their numbers, so a new unit relabels them without converting.",
	},
	run: ({ name, unit, metricId }, host) =>
		Effect.gen(function* () {
			const metrics = yield* storedMeasurementMetrics(host.executeRyotql);
			const metric = metrics.find(({ id }) => id === metricId);
			if (metric === undefined) {
				return yield* reject(catalogMessage("rejection.measurement-metric.missing"));
			}
			const key = measurementMetricKey(name);
			yield* requireFreeMetricKey(
				metrics.filter(({ id }) => id !== metricId),
				key,
			);
			return {
				output: {},
				changes: {
					entity: {
						name,
						target: entityUpdateTarget(metric),
						entitySchemaSlug: "measurement-metric",
						properties: measurementMetricProperties(key, measurementMetricUnit(key) ?? unit),
					},
				},
			};
		}),
});
