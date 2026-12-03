import { rootEntity } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import {
	MeasurementMetricCreateInput,
	MeasurementMetricCreateOutput,
} from "../../shared/measurement-metric-operations";
import { measurementMetricKey, measurementMetricUnit } from "../../shared/measurement-metrics";
import { measurementMetricProperties } from "../../shared/measurement-properties";
import { measurementMetricIds, measurementMetricPinChanges } from "./measurement-pins";

const AUTO_PINNED_METRICS = 2;

export default defineOperation({
	name: "Create measurement metric",
	slug: "measurement-metric-create",
	input: MeasurementMetricCreateInput,
	output: MeasurementMetricCreateOutput,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Create measurement metric",
		hints: { readOnly: false, idempotent: false, destructive: false },
		description:
			"Create a personal measurement metric with its unit and display settings. Returns the created metric ID and automatically pins it when space is available.",
	},
	run: ({ name, unit }, host) =>
		Effect.gen(function* () {
			const key = measurementMetricKey(name);
			const storedUnit = measurementMetricUnit(key) ?? unit;
			const existing = yield* measurementMetricIds(host.executeRyotql);
			const pin =
				existing.length < AUTO_PINNED_METRICS
					? yield* measurementMetricPinChanges(
							{ pinned: true, metric: rootEntity },
							host.executeRyotql,
						)
					: undefined;
			return {
				output: {},
				changes: {
					...pin,
					entity: {
						name,
						target: { kind: "create" },
						entitySchemaSlug: "measurement-metric",
						properties: measurementMetricProperties(key, storedUnit),
					},
				},
			};
		}),
});
