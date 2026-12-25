import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	conditional,
	count,
	dateAdd,
	dateBucket,
	defineRecipe,
	descending,
	entitySchemaPredicate,
	eq,
	eventSchemaPredicate,
	first,
	groupAscending,
	gte,
	inArray,
	join,
	latestEventField,
	literal,
	lt,
	MAX_PAGE_ROWS,
	minimum,
	now,
	parameters,
	propertyNumber,
	propertyText,
	type Recipe,
	relationshipSchemaPredicate,
	reportingGroupingExpression,
	reportingParameterFields,
	reportingPeriodPredicate,
	reportingTimeZone,
	schemaOwnerPredicate,
	selectedAggregate,
	selectedField,
	selectedMeasure,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import {
	JsonValue,
	type PluginIdentityReference,
	REPORTING_BUCKET_LIMIT,
} from "@ryot-io/plugin-kit/schema";

import { catalogMessage } from "./messages.generated";

export const MEASUREMENT_SERIES_BATCH_SIZE = Math.floor(MAX_PAGE_ROWS / REPORTING_BUCKET_LIMIT);
export const measurementPinRelationshipSchemaSlug = "measurement-metric-pinned";

const nullableString = Schema.NullOr(Schema.String);
export const measurementSummaryRecipe = (input: {
	readonly reference: PluginIdentityReference;
}) => {
	const metric = table("entity", "metric");
	const reading = table("event", "summaryReading");
	const pin = table("relationship", "summaryPin");
	const metricReadings = and(
		schemaOwnerPredicate(reading, "eventSchemaPluginId", input.reference),
		eq(column(reading, "entityId"), column(metric, "id")),
		eq(column(reading, "eventSchemaSlug"), literal("measurement-reading")),
	);
	const latestAt = latestEventField(reading, {
		where: metricReadings,
		select: column(reading, "occurredAt"),
	});
	return defineRecipe({
		map: ({ metrics }) => Result.succeed(metrics),
		queries: {
			metrics: selectedRows(metric, {
				limit: 100,
				where: entitySchemaPredicate(metric, "measurement-metric", input.reference),
				orderBy: [
					descending(latestAt),
					ascending(column(metric, "name")),
					ascending(column(metric, "id")),
				],
				selection: {
					latestAt: selectedField(latestAt, nullableString),
					id: selectedField(column(metric, "id"), Schema.String),
					name: selectedField(column(metric, "name"), Schema.String),
					key: selectedField(propertyText(metric, "key"), nullableString),
					unit: selectedField(propertyText(metric, "unit"), nullableString),
					readingCount: selectedField(count(reading, { where: metricReadings }), Schema.Int),
					firstAt: selectedField(
						minimum(reading, column(reading, "occurredAt"), { where: metricReadings }),
						nullableString,
					),
					latestValue: selectedField(
						latestEventField(reading, {
							where: metricReadings,
							select: propertyNumber(reading, "value"),
						}),
						Schema.NullOr(Schema.Finite),
					),
					pinnedAt: selectedField(
						first(pin, {
							select: column(pin, "createdAt"),
							orderBy: [ascending(column(pin, "createdAt"))],
							where: and(
								eq(column(pin, "sourceEntityId"), column(metric, "id")),
								relationshipSchemaPredicate(
									pin,
									measurementPinRelationshipSchemaSlug,
									input.reference,
								),
							),
						}),
						nullableString,
					),
				},
			}),
		},
	});
};
const seriesParameters = parameters({
	fields: {
		...reportingParameterFields,
		firstAt: {
			type: "datetime",
			label: catalogMessage("query-parameter.first-reading"),
			description:
				"Earliest recorded reading in the selected metrics; omit when they have no readings",
		},
		metricIds: {
			type: "array",
			label: catalogMessage("query-parameter.metrics"),
			description: "Measurement metrics whose bucket averages to read",
			validation: { required: true, maxItems: MEASUREMENT_SERIES_BATCH_SIZE },
			items: {
				type: "string",
				description: "Measurement metric ID",
				label: catalogMessage("query-parameter.metric"),
			},
		},
	},
});
export const measurementSeriesRecipe = (input: { readonly reference: PluginIdentityReference }) => {
	const reading = table("event", "seriesReading");
	const metric = table("entity", "seriesMetric");
	const group = (at: Parameters<typeof dateBucket>[0]) => {
		const groupBucket = (bucket: "day" | "week" | "year" | "month") =>
			dateBucket(at, { bucket, timeZone: reportingTimeZone });
		const allTime = conditional(
			seriesParameters.whenSet(
				"firstAt",
				gte(seriesParameters.value("firstAt"), dateAdd(now(), -REPORTING_BUCKET_LIMIT * 7, "day")),
			),
			groupBucket("week"),
			conditional(
				seriesParameters.whenSet(
					"firstAt",
					gte(
						seriesParameters.value("firstAt"),
						dateAdd(now(), -REPORTING_BUCKET_LIMIT * 28, "day"),
					),
				),
				groupBucket("month"),
				groupBucket("year"),
			),
		);
		const selected = reportingGroupingExpression((bucket) =>
			dateBucket(at, { bucket, timeZone: reportingTimeZone }),
		);
		return conditional(
			eq(seriesParameters.value("consistency"), literal(true)),
			groupBucket("day"),
			conditional(eq(seriesParameters.value("range"), literal("all-time")), allTime, selected),
		);
	};
	return defineRecipe({
		parameters: seriesParameters.schema,
		map: ({ metrics, averages }) =>
			metrics.pageInfo.hasMore
				? Result.fail(new Error("Measurement series response is truncated"))
				: Result.succeed(
						metrics.items.map((selectedMetric) => {
							const rows = averages.items.filter((row) => row.metricId === selectedMetric.id);
							return {
								metricId: selectedMetric.id,
								points: rows.map(({ at, value }) => ({ at, value })),
								readingCount: rows.reduce((total, row) => total + row.count, 0),
							};
						}),
					),
		queries: {
			metrics: selectedRows(metric, {
				limit: MEASUREMENT_SERIES_BATCH_SIZE,
				orderBy: [ascending(column(metric, "id"))],
				selection: { id: selectedField(column(metric, "id"), Schema.String) },
				where: and(
					entitySchemaPredicate(metric, "measurement-metric", input.reference),
					inArray(column(metric, "id"), seriesParameters.list("metricIds")),
				),
			}),
			averages: selectedAggregate(reading, {
				orderBy: [groupAscending("metricId"), groupAscending("at")],
				groupBy: {
					metricId: selectedField(column(reading, "entityId"), Schema.String),
					at: selectedField(group(column(reading, "occurredAt")), Schema.String),
				},
				measures: {
					count: selectedMeasure({ function: "count" }, Schema.Int),
					value: selectedMeasure(
						{ function: "average", expr: propertyNumber(reading, "value") },
						Schema.Finite,
					),
				},
				where: and(
					schemaOwnerPredicate(reading, "eventSchemaPluginId", input.reference),
					eq(column(reading, "eventSchemaSlug"), literal("measurement-reading")),
					inArray(column(reading, "entityId"), seriesParameters.list("metricIds")),
					reportingPeriodPredicate(column(reading, "occurredAt")),
					seriesParameters.choice("rangeKind", {
						week: and(),
						year: and(),
						month: and(),
						custom: and(),
						rolling: and(),
						"all-time": lt(column(reading, "occurredAt"), now()),
					}),
				),
			}),
		},
	});
};
export type MeasurementSeries = Recipe.Success<ReturnType<typeof measurementSeriesRecipe>>[number];
export type MeasurementSummary = Recipe.Success<
	ReturnType<typeof measurementSummaryRecipe>
>["items"][number];
export const measurementEntryRecipe = (() => {
	const inputParameters = parameters({
		fields: {
			entryId: {
				type: "string",
				validation: { required: true },
				description: "Entry Id for this selection",
				label: catalogMessage("query-parameter.entry"),
			},
		},
	});
	const entry = table("entity", "entry");
	const reading = table("event", "reading");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ entry: found }) => Result.succeed(found ?? null),
		queries: {
			entry: selectedOptionalRow(entry, {
				orderBy: [ascending(column(entry, "id"))],
				where: and(
					eq(column(entry, "id"), inputParameters.value("entryId")),
					eq(column(entry, "ownership"), literal("own")),
					entitySchemaPredicate(entry, "measurement-entry", { kind: "self" }),
				),
				selection: {
					id: selectedField(column(entry, "id"), Schema.String),
					name: selectedField(column(entry, "name"), Schema.String),
					updatedAt: selectedField(column(entry, "updatedAt"), Schema.String),
					properties: selectedField(
						column(entry, "properties"),
						Schema.Record(Schema.String, JsonValue),
					),
					readingCount: selectedField(
						count(reading, {
							where: and(
								eq(column(reading, "sessionEntityId"), column(entry, "id")),
								schemaOwnerPredicate(reading, "eventSchemaPluginId", { kind: "self" }),
								eq(column(reading, "eventSchemaSlug"), literal("measurement-reading")),
							),
						}),
						Schema.Int,
					),
				},
			}),
		},
	});
})();
export const measurementEntryReadingsRecipe = (input: {
	readonly reference: PluginIdentityReference;
}) => {
	const inputParameters = parameters({
		fields: {
			entryId: {
				type: "string",
				validation: { required: true },
				description: "Entry Id for this selection",
				label: catalogMessage("query-parameter.entry"),
			},
		},
	});
	const reading = table("event", "reading");
	const metric = table("entity", "metric");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ readings }) => Result.succeed(readings),
		queries: {
			readings: selectedRows(reading, {
				limit: 100,
				orderBy: [ascending(column(reading, "id"))],
				joins: [join("inner", metric, eq(column(reading, "entityId"), column(metric, "id")))],
				selection: {
					id: selectedField(column(reading, "id"), Schema.String),
					metricId: selectedField(column(metric, "id"), Schema.String),
					value: selectedField(propertyNumber(reading, "value"), Schema.Finite),
				},
				where: and(
					eq(column(reading, "sessionEntityId"), inputParameters.value("entryId")),
					eventSchemaPredicate(
						reading,
						metric,
						"measurement-metric",
						"measurement-reading",
						input.reference,
					),
				),
			}),
		},
	});
};
export const measurementMetricIdsRecipe = (() => {
	const inputParameters = parameters({
		fields: {
			metricIds: {
				type: "array",
				validation: { required: true },
				description: "metricIds for this selection",
				label: catalogMessage("query-parameter.metrics"),
				items: {
					type: "string",
					description: "Selected ID",
					label: catalogMessage("query-parameter.id"),
				},
			},
		},
	});
	const metric = table("entity", "metric");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ metrics }) => Result.succeed(metrics),
		queries: {
			metrics: selectedRows(metric, {
				limit: 100,
				orderBy: [ascending(column(metric, "id"))],
				selection: { id: selectedField(column(metric, "id"), Schema.String) },
				where: and(
					inArray(column(metric, "id"), inputParameters.list("metricIds")),
					entitySchemaPredicate(metric, "measurement-metric", { kind: "self" }),
				),
			}),
		},
	});
})();
export const measurementPageReadingsRecipe = (input: {
	readonly reference: PluginIdentityReference;
}) => {
	const inputParameters = parameters({
		fields: {
			entryIds: {
				type: "array",
				validation: { required: true },
				description: "Entry Ids for this selection",
				label: catalogMessage("query-parameter.entries"),
				items: {
					type: "string",
					description: "Selection value",
					label: catalogMessage("query-parameter.value"),
				},
			},
		},
	});
	const reading = table("event", "reading");
	const metric = table("entity", "metric");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ readings }) => Result.succeed(readings),
		queries: {
			readings: selectedRows(reading, {
				limit: 100,
				orderBy: [ascending(column(reading, "id"))],
				joins: [join("inner", metric, eq(column(reading, "entityId"), column(metric, "id")))],
				where: and(
					inArray(column(reading, "sessionEntityId"), inputParameters.list("entryIds")),
					eventSchemaPredicate(
						reading,
						metric,
						"measurement-metric",
						"measurement-reading",
						input.reference,
					),
				),
				selection: {
					id: selectedField(column(reading, "id"), Schema.String),
					metricId: selectedField(column(metric, "id"), Schema.String),
					value: selectedField(propertyNumber(reading, "value"), Schema.Finite),
					entryId: selectedField(column(reading, "sessionEntityId"), Schema.String),
				},
			}),
		},
	});
};
export type MeasurementEntryReading = Recipe.Success<
	ReturnType<typeof measurementPageReadingsRecipe>
>["items"][number];
export const pinnedMeasurementMetricIdsRecipe = (() => {
	const pin = table("relationship", "pin");
	return defineRecipe({
		map: ({ pins }) => Result.succeed(pins.items.map(({ metricId }) => metricId)),
		queries: {
			pins: selectedRows(pin, {
				limit: 100,
				orderBy: [ascending(column(pin, "id"))],
				selection: { metricId: selectedField(column(pin, "sourceEntityId"), Schema.String) },
				where: relationshipSchemaPredicate(pin, measurementPinRelationshipSchemaSlug, {
					kind: "self",
				}),
			}),
		},
	});
})();
/** The account's metrics as they are stored, to check a name against or to change one. */
export const storedMeasurementMetricsRecipe = (() => {
	const inputParameters = parameters({ fields: {} });
	const metric = table("entity", "metric");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ metrics }) => Result.succeed(metrics),
		queries: {
			metrics: selectedRows(metric, {
				limit: 1000,
				orderBy: [ascending(column(metric, "id"))],
				where: entitySchemaPredicate(metric, "measurement-metric", { kind: "self" }),
				selection: {
					id: selectedField(column(metric, "id"), Schema.String),
					name: selectedField(column(metric, "name"), Schema.String),
					key: selectedField(propertyText(metric, "key"), nullableString),
					updatedAt: selectedField(column(metric, "updatedAt"), Schema.String),
					properties: selectedField(
						column(metric, "properties"),
						Schema.Record(Schema.String, JsonValue),
					),
				},
			}),
		},
	});
})();
