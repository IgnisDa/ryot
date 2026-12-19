import { createEventChange, existingEntity, rootEntity } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { EntityId, NumericActionInput } from "@ryot-io/plugin-kit/schema";

import {
	measurementEntryEntity,
	measurementReadingProperties,
} from "../../shared/measurement-properties";
import {
	MeasurementReadingLogInput,
	MeasurementReadingLogOutput,
} from "../../shared/measurement-reading-operations";
import { catalogMessage } from "../../shared/messages.generated";
import { requireMeasurementMetrics } from "./measurement-readings";

export default defineOperation({
	slug: "measurement-reading-log",
	name: "Log measurement readings",
	output: MeasurementReadingLogOutput,
	input: Schema.Union([MeasurementReadingLogInput, NumericActionInput]),
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Log measurement",
		hints: { idempotent: false, destructive: false },
		numericAction: {
			rows: "metrics",
			query: "measurement-metrics",
			title: catalogMessage("client.measurements.log"),
		},
		description:
			"Record measurement values at a supplied time for selected metrics. Returns a saved count and completion status; repeated calls can create additional entries.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			const { occurredAt } = input;
			const { values, comment } =
				"values" in input
					? input
					: { comment: undefined, values: [{ value: input.value, metricId: input.optionId }] };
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
