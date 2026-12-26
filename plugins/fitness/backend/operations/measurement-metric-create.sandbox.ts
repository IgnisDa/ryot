import {
	type ChangeSetEntityReference,
	existingEntity,
	rootEntity,
} from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EntityId } from "@ryot-io/plugin-kit/schema";

import { measurementMetricKey, measurementMetricUnit } from "../../shared/measurement-metrics";
import { measurementMetricProperties } from "../../shared/measurement-properties";
import { measurementMetricCreateContract } from "../../shared/operation-contracts";
import { measurementMetricPinChanges, pinnedMeasurementMetricIds } from "./measurement-pins";
import { requireFreeMetricKey, storedMeasurementMetrics } from "./measurement-readings";

const AUTO_PINNED_METRICS = 2;

export default defineOperation({
	name: "Create measurement metric",
	contract: measurementMetricCreateContract,
	public: {
		demoAccess: "protected",
		title: "Create measurement metric",
		hints: { idempotent: false, destructive: false },
		description:
			"Create a personal measurement metric with its unit and display settings. Returns the created metric ID and automatically pins it when space is available.",
	},
	run: ({ name, unit }, host) =>
		Effect.gen(function* () {
			const key = measurementMetricKey(name);
			const storedUnit = measurementMetricUnit(key) ?? unit;
			const existing = yield* storedMeasurementMetrics(host.executeRyotql);
			yield* requireFreeMetricKey(existing, key);
			const pins: ChangeSetEntityReference[] = [];
			if (existing.length < AUTO_PINNED_METRICS) {
				const pinned = yield* pinnedMeasurementMetricIds(host.executeRyotql);
				if (pinned.length === 0) {
					pins.push(...existing.map(({ id }) => existingEntity(EntityId.make(id))));
				}
				pins.push(rootEntity);
			}
			const pin =
				pins.length === 0
					? undefined
					: yield* measurementMetricPinChanges({ pinned: true, metrics: pins }, host.executeRyotql);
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
