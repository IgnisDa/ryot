import { createEventChange, existingEntity, rootEntity } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { EntityId } from "@ryot-app/plugin-kit/schema";

import {
	measurementEntryEntity,
	measurementReadingProperties,
} from "../../shared/measurement-properties";
import {
	MeasurementReadingLogInput,
	MeasurementReadingLogOutput,
} from "../../shared/measurement-reading-operations";
import { requireMeasurementMetrics } from "./measurement-readings";

export default defineOperation({
	slug: "measurement-reading-log",
	name: "Log measurement readings",
	input: MeasurementReadingLogInput,
	output: MeasurementReadingLogOutput,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Log measurement",
		hints: { readOnly: false, idempotent: false, destructive: false },
		description:
			"Record measurement values at a supplied time for selected metrics. Returns a saved count and completion status; repeated calls can create additional entries.",
	},
	run: ({ values, comment, occurredAt }, host) =>
		Effect.gen(function* () {
			yield* requireMeasurementMetrics(
				values.map(({ metricId }) => metricId),
				host.executeRyotql,
			);
			return {
				output: { count: values.length },
				changes: {
					entity: { ...measurementEntryEntity(occurredAt, comment), target: { kind: "create" } },
					events: {
						changes: values.map(({ value, metricId }) =>
							createEventChange(`reading:${metricId}`, {
								occurredAt,
								session: rootEntity,
								eventSchemaSlug: "measurement-reading",
								entity: existingEntity(EntityId.make(metricId)),
								properties: measurementReadingProperties(value),
							}),
						),
					},
				},
			};
		}),
});
