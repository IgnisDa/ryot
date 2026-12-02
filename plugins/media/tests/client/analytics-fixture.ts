import { Result } from "@ryot-app/plugin-client-sdk/effect";
import { type Reported, reportingExecution } from "@ryot-app/plugin-client-sdk/plugin";
import { reportingArguments } from "@ryot-app/ryotql-recipes/reporting-parameters";
import { bindRecipe } from "@ryot-app/ryotql-recipes/test-utils";

import type {
	AnalyticsInput,
	MediaAnalyticsProcessing,
	MediaAnalyticsSummary,
} from "../../client/analytics/model";
import { mediaAnalyticsSummaryRecipe } from "../../shared/analytics-recipes";
import { consumptionRollup } from "../../shared/consumption-rollup";
import { servedTypeName } from "./served-names";

export const reportingSelectionResponse = (argumentsValue: Readonly<Record<string, unknown>>) => ({
	type: "rows" as const,
	pageInfo: { limit: 1, hasMore: false, nextCursor: null },
	items: [
		{
			range: argumentsValue["range"] ?? "rolling",
			comparison: argumentsValue["comparison"] ?? "none",
			consistency: argumentsValue["consistency"] ?? false,
		},
	],
});

type Row = Readonly<Record<string, unknown>>;
type Period = {
	readonly activeDays?: number;
	readonly types?: readonly Row[];
	readonly reviews?: readonly Row[];
};

export const zeroMeasures = Object.fromEntries(
	consumptionRollup.measures.map(({ name }) => [name, 0]),
);

export const analyticsTypeRow = (mediaType: string, values: Row = {}): Row => ({
	mediaType,
	activeDays: 0,
	distinctTitles: 0,
	label: servedTypeName(mediaType),
	...zeroMeasures,
	...values,
});

export const analyticsReviewRow = (mediaType: string, values: Row = {}): Row => ({
	rated: 0,
	mediaType,
	reviews: 0,
	averageRating: null,
	label: servedTypeName(mediaType),
	...values,
});

const defaultTypes = [analyticsTypeRow("book"), analyticsTypeRow("show-episode")];
const aggregate = (items: readonly Row[]) => ({
	items,
	type: "aggregate",
	pageInfo: { limit: 100, hasMore: false, nextCursor: null },
});

export const analyticsSummary = (
	input: AnalyticsInput,
	options: {
		readonly now?: number;
		readonly current?: Period;
		readonly previous?: Period;
		readonly unknownDate?: number;
		readonly processing?: MediaAnalyticsProcessing;
	} = {},
): Reported<MediaAnalyticsSummary> => {
	const now = options.now ?? Date.parse("2026-11-01T18:00:00Z");
	const period = (prefix: string, values: Period = {}) => ({
		[`${prefix}Reviews`]: aggregate(values.reviews ?? []),
		[`${prefix}Types`]: aggregate(values.types ?? defaultTypes),
		[`${prefix}ActiveDays`]: aggregate([{ activeDays: values.activeDays ?? 0 }]),
	});
	const reporting = reportingExecution(input.selection, {
		now,
		weekStart: 1,
		timeZone: input.timeZone,
	});
	const summary = Result.getOrThrow(
		bindRecipe(
			mediaAnalyticsSummaryRecipe({
				reference: { ...input, reporting: reporting.resolved }.reference,
			}),
			{ ...reportingArguments(input.selection), entityId: input.entityId },
		).decode({
			data: {
				selection: reportingSelectionResponse(reportingArguments(input.selection)),
				...period("current", options.current),
				...period("previous", options.previous),
				undated: aggregate([{ count: options.unknownDate ?? 0 }]),
				processing: aggregate([
					{
						failed: options.processing === "failed" ? 1 : 0,
						pending: options.processing === "pending" ? 1 : 0,
					},
				]),
				labels: {
					type: "rows",
					pageInfo: { limit: 100, hasMore: false, nextCursor: null },
					items: [
						...new Map(
							[options.current?.types ?? defaultTypes, options.previous?.types ?? defaultTypes]
								.flat()
								.map((row) => [row["mediaType"], { label: row["label"], slug: row["mediaType"] }]),
						).values(),
					],
				},
			},
		}),
	);
	return {
		...summary,
		reporting,
		previous: reporting.resolved.previous === null ? null : summary.previous,
	};
};
