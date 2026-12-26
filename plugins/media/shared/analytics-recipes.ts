import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import { Message } from "@ryot-io/plugin-kit/messages";
import {
	and,
	ascending,
	castBoolean,
	castDate,
	castJson,
	castText,
	column,
	conditional,
	contains,
	countAll,
	countIf,
	dateBucket,
	defineRecipe,
	descending,
	eq,
	foldBacklogPredicate,
	foldedEvents,
	foldStatusMeasures,
	groupAscending,
	gt,
	isNotNull,
	join,
	literal,
	localDate,
	localHour,
	measureDescending,
	NullableNumber,
	or,
	parameters,
	projectionProcessingState,
	reportingGroupingExpression,
	reportingParameterFields,
	reportingParameters,
	reportingTimeZone,
	type ReportingWindow,
	reportingWindow,
	schemaOwnerPredicate,
	selectedAggregate,
	selectedField,
	selectedMeasure,
	selectedOptionalRow,
	selectedRow,
	selectedRows,
	sumOf,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import type { PluginIdentityReference } from "@ryot-io/plugin-kit/schema";
import { REPORTING_BUCKET_LIMIT, staticChoices, UTC } from "@ryot-io/plugin-kit/schema";

import { MediaActivityDetails } from "./activity-details";
import { ConsumptionBasis, MediaPosition, SourceProgress } from "./consumption";
import { ConsumptionContribution, consumptionEventSlugs } from "./consumption-projection";
import {
	consumptionDetail,
	consumptionRollupDetail,
	consumptionRows,
	type ConsumptionScope,
	consumptionScope,
	consumptionScopeParameterFields,
	consumptionValue,
	labelMediaTypes,
	mediaTypeJoin,
	mediaTypeLabels,
} from "./consumption-recipes";
import type { Table } from "./entity-selections";
import type { Predicate, ScalarExpression } from "./lifecycle-expressions";
import { eventSlugIsOneOf } from "./lifecycle-expressions";
import { mediaFolds } from "./media-schema-slugs";
import { catalogMessage } from "./messages.generated";
import { reviewRating } from "./user-rating";

export type MediaAnalyticsInput = ConsumptionScope;
type MediaAnalyticsQueryInput = {
	readonly reference: PluginIdentityReference;
	readonly reporting: {
		readonly grouping: Parameters<typeof dateBucket>[1]["bucket"];
		readonly timeZone: Parameters<typeof dateBucket>[1]["timeZone"];
	};
};
const mediaTypeParameter = {
	type: "string",
	label: catalogMessage("query-parameter.media-type"),
	description: "Restrict results to one kind of media",
} as const;
const mediaFilterParameters = parameters({ fields: { mediaType: mediaTypeParameter } });
export type MediaAnalyticsFilter = {
	readonly hour?: number;
	readonly mediaType?: string;
	readonly activeOnly?: boolean;
};

const flag = (event: Table, ...path: string[]) =>
	eq(castBoolean(consumptionValue(event, ...path)), literal(true));
const attributionKind = (event: Table) => castText(consumptionValue(event, "attribution", "kind"));
const attributedAt = (event: Table) => castDate(consumptionValue(event, "attribution", "value"));

type ConsumptionRows = ReturnType<typeof consumptionRollupDetail>["rows"];

const completionMeasures = (rows: ConsumptionRows) => ({
	titleCompletions: sumOf(rows.measure("titleCompletions")),
	activeObservations: sumOf(rows.measure("activeObservations")),
	episodeCompletions: sumOf(rows.measure("episodeCompletions")),
});

const consumptionMeasures = (rows: ConsumptionRows) => ({
	pagesKnown: sumOf(rows.measure("pagesKnown")),
	minutesKnown: sumOf(rows.measure("minutesKnown")),
	pagesMissing: sumOf(rows.measure("pagesMissing")),
	volumesKnown: sumOf(rows.measure("volumesKnown")),
	pagesRecorded: sumOf(rows.measure("pagesRecorded")),
	chaptersKnown: sumOf(rows.measure("chaptersKnown")),
	minutesMissing: sumOf(rows.measure("minutesMissing")),
	pagesEstimated: sumOf(rows.measure("pagesEstimated")),
	volumesMissing: sumOf(rows.measure("volumesMissing")),
	minutesRecorded: sumOf(rows.measure("minutesRecorded")),
	pagesSuperseded: sumOf(rows.measure("pagesSuperseded")),
	chaptersMissing: sumOf(rows.measure("chaptersMissing")),
	volumesRecorded: sumOf(rows.measure("volumesRecorded")),
	minutesEstimated: sumOf(rows.measure("minutesEstimated")),
	chaptersRecorded: sumOf(rows.measure("chaptersRecorded")),
	volumesEstimated: sumOf(rows.measure("volumesEstimated")),
	minutesSuperseded: sumOf(rows.measure("minutesSuperseded")),
	chaptersEstimated: sumOf(rows.measure("chaptersEstimated")),
	volumesSuperseded: sumOf(rows.measure("volumesSuperseded")),
	chaptersSuperseded: sumOf(rows.measure("chaptersSuperseded")),
	...completionMeasures(rows),
});
const distinctWhere = (
	rows: ConsumptionRows,
	measure: "titleCompletions" | "activeObservations",
	value: ScalarExpression,
) =>
	selectedMeasure(
		{
			function: "countDistinct",
			expr: conditional(gt(rows.measure(measure), literal(0)), value, literal(null)),
		},
		Schema.Finite,
	);
const activeDays = (rows: ConsumptionRows) => distinctWhere(rows, "activeObservations", rows.day);
const periodSummary = (input: MediaAnalyticsQueryInput, period: ReportingWindow, alias: string) => {
	const source = consumptionRollupDetail(input, `${alias}Consumption`, period);
	const review = table("event", `${alias}Review`);
	const reviewed = table("entity", `${alias}Reviewed`);
	const reviewType = mediaTypeJoin(reviewed, `${alias}ReviewType`, input.reference);
	return {
		activeDays: selectedAggregate(source.rows.table, {
			where: source.where,
			measures: { activeDays: activeDays(source.rows) },
		}),
		types: selectedAggregate(source.rows.table, {
			limit: 100,
			where: source.where,
			orderBy: [groupAscending("mediaType")],
			groupBy: { mediaType: selectedField(source.rows.dimension("mediaType"), Schema.String) },
			measures: {
				...consumptionMeasures(source.rows),
				activeDays: activeDays(source.rows),
				distinctTitles: distinctWhere(
					source.rows,
					"titleCompletions",
					source.rows.dimension("entityId"),
				),
			},
		}),
		reviews: selectedAggregate(review, {
			orderBy: [groupAscending("mediaType")],
			groupBy: { label: reviewType.label, mediaType: reviewType.slug },
			joins: [
				join("inner", reviewed, eq(column(review, "entityId"), column(reviewed, "id"))),
				reviewType.join,
			],
			measures: {
				reviews: countAll,
				rated: countIf(isNotNull(reviewRating(review))),
				averageRating: selectedMeasure(
					{ function: "average", expr: reviewRating(review) },
					NullableNumber,
				),
			},
			where: and(
				consumptionScope(review, input),
				schemaOwnerPredicate(reviewed, "entitySchemaPluginId", input.reference),
				eq(column(review, "eventSchemaSlug"), literal("review")),
				period.where(column(review, "occurredAt")),
			),
		}),
	};
};
const reportingSelection = (reference: PluginIdentityReference) => {
	const plugin = table("plugin", "reportingPlugin");
	return selectedRow(plugin, {
		where: schemaOwnerPredicate(plugin, "id", reference),
		selection: {
			range: selectedField(reportingParameters.value("range"), Schema.String),
			comparison: selectedField(reportingParameters.value("comparison"), Schema.String),
			consistency: selectedField(reportingParameters.value("consistency"), Schema.Boolean),
		},
	});
};
const hasComparison = (selection: {
	readonly range: string;
	readonly comparison: string;
	readonly consistency: boolean;
}) =>
	selection.comparison === "previous-period" &&
	selection.range !== "all-time" &&
	!selection.consistency;

export const mediaAnalyticsSummaryRecipe = (structural: {
	readonly reference: PluginIdentityReference;
}) => {
	const args = parameters({
		fields: { ...reportingParameterFields, ...consumptionScopeParameterFields },
	});
	const input = {
		reference: structural.reference,
		reporting: {
			timeZone: reportingTimeZone,
			current: reportingWindow("current"),
			previous: reportingWindow("previous"),
			grouping: reportingParameters.value("grouping"),
		},
	};
	const resolved = input.reporting;
	const current = periodSummary(input, resolved.current, "current");
	const previous = periodSummary(input, resolved.previous, "previous");
	const processing = table("event", "processingEvent");
	const backlog = table("foldBacklog", "processingBacklog");
	const undated = table("event", "undatedEvent");
	return defineRecipe({
		parameters: args.schema,
		map: (result) =>
			Result.gen(function* () {
				const labels = result.labels.items;
				return {
					unknownDate: result.undated.count,
					processing: projectionProcessingState(result.processing),
					current: {
						reviews: result.currentReviews.items,
						activeDays: result.currentActiveDays.activeDays,
						types: yield* labelMediaTypes(labels, result.currentTypes.items),
					},
					previous: hasComparison(result.selection)
						? {
								reviews: result.previousReviews.items,
								activeDays: result.previousActiveDays.activeDays,
								types: yield* labelMediaTypes(labels, result.previousTypes.items),
							}
						: null,
				};
			}),
		queries: {
			currentTypes: current.types,
			previousTypes: previous.types,
			currentReviews: current.reviews,
			previousReviews: previous.reviews,
			currentActiveDays: current.activeDays,
			previousActiveDays: previous.activeDays,
			selection: reportingSelection(structural.reference),
			labels: mediaTypeLabels("summaryTypeLabel", structural.reference),
			undated: selectedAggregate(undated, {
				measures: { count: countAll },
				where: and(
					consumptionScope(undated, input),
					consumptionRows(undated),
					contains(column(undated, "properties"), literal({ dateUnknown: true })),
				),
			}),
			processing: selectedAggregate(backlog, {
				measures: foldStatusMeasures(backlog),
				where: foldBacklogPredicate(backlog, {
					reference: input.reference,
					covers: foldedEvents(
						{
							from: processing,
							where: and(consumptionScope(processing, input), consumptionRows(processing)),
						},
						{ folds: mediaFolds, reference: input.reference },
					),
				}),
			}),
		},
	});
};
const filtered = (where: Predicate, mediaType: ScalarExpression) =>
	and(
		where,
		mediaFilterParameters.whenSet(
			"mediaType",
			eq(mediaType, mediaFilterParameters.value("mediaType")),
		),
	);
const filteredRows = (source: ReturnType<typeof consumptionRollupDetail>) =>
	filtered(source.where, source.rows.dimension("mediaType"));
export const mediaAnalyticsTrendRecipe = (structural: {
	readonly reference: PluginIdentityReference;
}) => {
	const args = parameters({
		fields: {
			...reportingParameterFields,
			...consumptionScopeParameterFields,
			mediaType: mediaTypeParameter,
		},
	});
	const input = {
		reference: structural.reference,
		reporting: {
			timeZone: reportingTimeZone,
			current: reportingWindow("current"),
			previous: reportingWindow("previous"),
			grouping: reportingParameters.value("grouping"),
		},
	};
	const resolved = input.reporting;
	const trend = (period: ReportingWindow, alias: string) => {
		const source = consumptionRollupDetail(input, alias, period);
		return selectedAggregate(source.rows.table, {
			limit: REPORTING_BUCKET_LIMIT,
			orderBy: [groupAscending("at")],
			measures: consumptionMeasures(source.rows),
			where: and(filteredRows(source), isNotNull(source.rows.day)),
			groupBy: {
				at: selectedField(
					reportingGroupingExpression((bucket) =>
						localDate(dateBucket(source.rows.day, { bucket, timeZone: UTC }), { timeZone: UTC }),
					),
					Schema.String,
				),
			},
		});
	};
	return defineRecipe({
		parameters: args.schema,
		queries: {
			current: trend(resolved.current, "trendCurrent"),
			selection: reportingSelection(structural.reference),
			previous: trend(resolved.previous, "trendPrevious"),
		},
		map: ({ current, previous, selection }) =>
			Result.succeed({
				current: { items: current.items },
				previous: hasComparison(selection) ? { items: previous.items } : null,
			}),
	});
};
const currentReporting = (reference: PluginIdentityReference) => ({
	reference,
	period: reportingWindow("current"),
	reporting: { timeZone: reportingTimeZone, grouping: reportingParameters.value("grouping") },
});
const totalsParameterFields = {
	...reportingParameterFields,
	...consumptionScopeParameterFields,
	mediaType: mediaTypeParameter,
};
export const mediaTotalsRecipe = (structural: { readonly reference: PluginIdentityReference }) => {
	const { period, ...input } = currentReporting(structural.reference);
	const source = consumptionRollupDetail(input, "totals", period);
	return defineRecipe({
		map: ({ totals }) => Result.succeed(totals),
		parameters: parameters({ fields: totalsParameterFields }).schema,
		queries: {
			totals: selectedAggregate(source.rows.table, {
				where: filteredRows(source),
				measures: {
					...completionMeasures(source.rows),
					activeDays: activeDays(source.rows),
					minutesKnown: sumOf(source.rows.measure("minutesKnown")),
				},
			}),
		},
	});
};
const totalsMetrics = [
	"titleCompletions",
	"episodeCompletions",
	"activeObservations",
	"minutesKnown",
] as const;
const totalsTrendParameters = parameters({
	fields: {
		...totalsParameterFields,
		metric: {
			type: "enum",
			defaultValue: "titleCompletions",
			choices: staticChoices(totalsMetrics),
			label: catalogMessage("publishing.metric"),
			description: "Total to group over the selected period",
		},
	},
});
/** One chosen total over time, for readers that take a single value for each date. */
export const mediaTotalsTrendRecipe = (structural: {
	readonly reference: PluginIdentityReference;
}) => {
	const { period, ...input } = currentReporting(structural.reference);
	const source = consumptionRollupDetail(input, "totalsTrend", period);
	const value = (metric: (typeof totalsMetrics)[number]) => source.rows.measure(metric);
	const metricIs = (metric: (typeof totalsMetrics)[number]) =>
		eq(totalsTrendParameters.value("metric"), literal(metric));
	return defineRecipe({
		parameters: totalsTrendParameters.schema,
		map: ({ trend }) => Result.succeed(trend.items),
		queries: {
			trend: selectedAggregate(source.rows.table, {
				limit: REPORTING_BUCKET_LIMIT,
				orderBy: [groupAscending("at")],
				where: and(filteredRows(source), isNotNull(source.rows.day)),
				groupBy: {
					at: selectedField(
						reportingGroupingExpression((bucket) =>
							localDate(dateBucket(source.rows.day, { bucket, timeZone: UTC }), { timeZone: UTC }),
						),
						Schema.String,
					),
				},
				measures: {
					value: sumOf(
						conditional(
							metricIs("titleCompletions"),
							value("titleCompletions"),
							conditional(
								metricIs("episodeCompletions"),
								value("episodeCompletions"),
								conditional(
									metricIs("activeObservations"),
									value("activeObservations"),
									value("minutesKnown"),
								),
							),
						),
					),
				},
			}),
		},
	});
};
export const mediaAnalyticsHoursRecipe = (structural: {
	readonly reference: PluginIdentityReference;
}) => {
	const args = parameters({
		fields: {
			...reportingParameterFields,
			...consumptionScopeParameterFields,
			mediaType: mediaTypeParameter,
		},
	});
	const input = {
		reference: structural.reference,
		reporting: {
			timeZone: reportingTimeZone,
			current: reportingWindow("current"),
			previous: reportingWindow("previous"),
			grouping: reportingParameters.value("grouping"),
		},
	};
	const period = input.reporting.current;
	const source = consumptionRollupDetail(input, "analyticsHour", period);
	return defineRecipe({
		parameters: args.schema,
		map: ({ hourly }) => Result.succeed(hourly.items),
		queries: {
			hourly: selectedAggregate(source.rows.table, {
				limit: 24,
				orderBy: [groupAscending("hour")],
				measures: consumptionMeasures(source.rows),
				where: and(filteredRows(source), isNotNull(source.rows.at)),
				groupBy: {
					hour: selectedField(
						localHour(source.rows.at, { timeZone: input.reporting.timeZone }),
						Schema.Finite,
					),
				},
			}),
		},
	});
};
export const mediaAnalyticsRankingRecipe = (structural: {
	readonly reference: PluginIdentityReference;
}) => {
	const args = parameters({
		fields: {
			...reportingParameterFields,
			...consumptionScopeParameterFields,
			mediaType: mediaTypeParameter,
			rankingBy: {
				type: "enum",
				defaultValue: "activeObservations",
				label: catalogMessage("query-parameter.rank-by"),
				description: "Order titles by activity entries or completions",
				choices: {
					kind: "static",
					values: [
						{ value: "activeObservations" },
						{ value: "titleCompletions" },
						{ value: "episodeCompletions" },
					],
				},
			},
		},
	});
	const input = {
		reference: structural.reference,
		reporting: {
			timeZone: reportingTimeZone,
			current: reportingWindow("current"),
			previous: reportingWindow("previous"),
			grouping: reportingParameters.value("grouping"),
		},
	};
	const period = input.reporting.current;
	const source = consumptionRollupDetail(input, "analyticsRank", period);
	const title = source.rows.entity("entityId", "analyticsRankTitle");
	return defineRecipe({
		parameters: args.schema,
		map: ({ labels, ranking }) =>
			Result.map(labelMediaTypes(labels.items, ranking.items), (items) => ({ ...ranking, items })),
		queries: {
			labels: mediaTypeLabels("analyticsRankTypeLabel", structural.reference),
			ranking: selectedAggregate(source.rows.table, {
				limit: 100,
				joins: [title.join],
				where: filteredRows(source),
				measures: completionMeasures(source.rows),
				orderBy: args.choice("rankingBy", {
					titleCompletions: [measureDescending("titleCompletions"), groupAscending("entityId")],
					activeObservations: [measureDescending("activeObservations"), groupAscending("entityId")],
					episodeCompletions: [measureDescending("episodeCompletions"), groupAscending("entityId")],
				}),
				groupBy: {
					entityId: selectedField(source.rows.dimension("entityId"), Schema.String),
					mediaType: selectedField(source.rows.dimension("mediaType"), Schema.String),
					// Last, so the aggregate joins titles only for the page it returns.
					name: selectedField(column(title.table, "name"), Schema.NullOr(Schema.String)),
				},
			}),
		},
	});
};
const MediaConsumptionFacts = Schema.Struct({
	...MediaActivityDetails.fields,
	position: Schema.optionalKey(MediaPosition),
	sourceRun: Schema.optionalKey(Schema.String),
	calendarDate: Schema.optionalKey(Schema.String),
	dateUnknown: Schema.optionalKey(Schema.Boolean),
	completionKey: Schema.optionalKey(Schema.String),
	progressPercent: Schema.optionalKey(Schema.Finite),
	sourceProgress: Schema.optionalKey(SourceProgress),
	consumptionBasis: Schema.optionalKey(ConsumptionBasis),
});
/** Whether the person ever logged a title, whatever the period. */
export const mediaRecordedRecipe = (reference: PluginIdentityReference) => {
	const event = table("event", "recordedActivity");
	return defineRecipe({
		map: (data) => Result.succeed(data.event !== undefined),
		queries: {
			event: selectedOptionalRow(event, {
				orderBy: [ascending(column(event, "id"))],
				selection: { id: selectedField(column(event, "id"), Schema.String) },
				where: and(
					schemaOwnerPredicate(event, "eventSchemaPluginId", reference),
					eventSlugIsOneOf(event, consumptionEventSlugs),
				),
			}),
		},
	});
};
export const mediaAnalyticsRecordsRecipe = (structural: {
	readonly reference: PluginIdentityReference;
}) => {
	const args = parameters({
		fields: {
			...reportingParameterFields,
			...consumptionScopeParameterFields,
			mediaType: mediaTypeParameter,
			activeOnly: {
				type: "boolean",
				defaultValue: false,
				description: "Include only active observations",
				label: catalogMessage("query-parameter.active-only"),
			},
			hour: {
				type: "integer",
				validation: { minimum: 0, maximum: 23 },
				label: catalogMessage("query-parameter.hour"),
				description: "Reporting-zone hour of timed activity",
			},
		},
	});
	const input = {
		reference: structural.reference,
		reporting: {
			timeZone: reportingTimeZone,
			current: reportingWindow("current"),
			previous: reportingWindow("previous"),
			grouping: reportingParameters.value("grouping"),
		},
	};
	const period = input.reporting.current;
	const source = consumptionDetail(input, "analyticsRecord", period);
	const type = mediaTypeJoin(source.entity, "analyticsRecordType", input.reference);
	const event = source.event;
	const eventSchema = table("eventSchema", "analyticsRecordEventSchema");
	return defineRecipe({
		parameters: args.schema,
		map: ({ records }) => Result.succeed(records),
		queries: {
			records: selectedRows(event, {
				limit: 100,
				orderBy: [
					descending(column(event, "occurredAt")),
					descending(column(event, "orderCreatedAt")),
					descending(column(event, "orderKey")),
					descending(column(event, "id")),
				],
				joins: [
					...source.joins,
					type.join,
					join(
						"left",
						eventSchema,
						and(
							eq(column(eventSchema, "slug"), column(event, "eventSchemaSlug")),
							eq(
								column(eventSchema, "entitySchemaSlug"),
								column(source.entity, "entitySchemaSlug"),
							),
							schemaOwnerPredicate(eventSchema, "pluginId", input.reference),
						),
					),
				],
				where: and(
					filtered(source.where, column(source.entity, "entitySchemaSlug")),
					or(eq(args.value("activeOnly"), literal(false)), flag(event, "activeObservation")),
					args.whenSet(
						"hour",
						and(
							eq(attributionKind(event), literal("instant")),
							eq(
								localHour(attributedAt(event), { timeZone: reportingTimeZone }),
								args.value("hour"),
							),
						),
					),
				),
				selection: {
					label: type.label,
					mediaType: type.slug,
					id: selectedField(column(event, "id"), Schema.String),
					eventLabel: selectedField(column(eventSchema, "name"), Message),
					entityId: selectedField(column(event, "entityId"), Schema.String),
					name: selectedField(column(source.entity, "name"), Schema.String),
					orderKey: selectedField(column(event, "orderKey"), Schema.String),
					occurredAt: selectedField(column(event, "occurredAt"), Schema.String),
					eventType: selectedField(column(event, "eventSchemaSlug"), Schema.String),
					orderCreatedAt: selectedField(column(event, "orderCreatedAt"), Schema.String),
					facts: selectedField(castJson(column(event, "properties")), MediaConsumptionFacts),
					contribution: selectedField(castJson(consumptionValue(event)), ConsumptionContribution),
					restriction: selectedField(column(source.entity, "restriction"), Schema.NullOr(Message)),
				},
			}),
		},
	});
};
