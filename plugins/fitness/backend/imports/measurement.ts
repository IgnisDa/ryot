import type { GenericImportWriteItem } from "@ryot-io/plugin-backend-sdk/imports";

import { measurementMetricUnit } from "../../shared/measurement-metrics";
import {
	measurementEntryEntity,
	measurementMetricProperties,
	measurementReadingProperties,
} from "../../shared/measurement-properties";
import { measurementOperationId, measurementRecordId } from "./identity";
import type { OpenScaleNormalizedItem } from "./open-scale";
import { fitnessImportUnits } from "./units";

export const toMeasurementWriteItem = (
	measurement: OpenScaleNormalizedItem,
): GenericImportWriteItem => {
	const operationId = (...parts: Array<string | number>) =>
		measurementOperationId(measurement.itemIndex, ...parts);
	const { comment, recordedAt, statistics } = measurement.properties;
	const attribution = {
		sourceLabel: measurement.sourceLabel,
		sourceIdentifier: measurement.sourceIdentifier,
		recordId: measurementRecordId(measurement.itemIndex),
	};
	return {
		relationships: [],
		subjectEntityAlias: "entry",
		itemIndex: measurement.itemIndex,
		sourceLabel: measurement.sourceLabel,
		sourceIdentifier: measurement.sourceIdentifier,
		recordId: measurementRecordId(measurement.itemIndex),
		events: statistics.map((statistic, index) => ({
			attribution,
			occurredAt: recordedAt,
			sessionEntityAlias: "entry",
			entityAlias: `metric-${index}`,
			eventSchemaSlug: "measurement-reading",
			operationId: operationId("reading", index),
			properties: measurementReadingProperties(statistic.value),
			...(index === 0
				? { outcome: { recordKind: "measurements", unit: fitnessImportUnits.measurements } }
				: {}),
		})),
		entities: [
			{
				scope: "user",
				alias: "entry",
				operationId: operationId("entry"),
				...measurementEntryEntity(recordedAt, comment),
			},
			...statistics.map((statistic, index) => {
				const unit = measurementMetricUnit(statistic.key);
				return {
					name: statistic.label,
					scope: "user" as const,
					alias: `metric-${index}`,
					entitySchemaSlug: "measurement-metric",
					operationId: operationId("metric", index),
					properties: measurementMetricProperties(statistic.key, unit),
					match: {
						name: statistic.label,
						nameNormalization: "slug" as const,
						properties: { key: statistic.key },
					},
				};
			}),
		],
	};
};
