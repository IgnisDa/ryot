import {
	createComparedQuery,
	createConsistencyQuery,
	createReportedPageQuery,
	createReportedQuery,
	createRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import { reportingArguments } from "@ryot-io/plugin-kit/ryotql";

import {
	type FitnessAnalyticsMetric,
	fitnessAnalyticsTotalsRecipe,
	fitnessAnalyticsTrendRecipe,
	fitnessAnalyticsWorkoutsRecipe,
	fitnessMeasurementReadingsRecipe,
	fitnessMeasurementTrendRecipe,
	fitnessRecordedRecipe,
	fitnessWorkoutStartsByHourRecipe,
	historicalFitnessRankingRecipe,
} from "../../shared/analytics-recipes";
import { measurementSummaryRecipe } from "../../shared/measurement-recipes";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import type {
	AnalyticsInput,
	AnalyticsRanking,
	AnalyticsTotals,
	AnalyticsTrend,
	AnalyticsWorkouts,
	MeasurementMetrics,
	MeasurementReadings,
	MeasurementTrend,
	WorkoutHours,
} from "./reporting-model";

type MeasurementInput = { readonly metricId: string } & Omit<AnalyticsInput, "filter">;
const filteredArguments = (input: AnalyticsInput) => ({
	filterId: input.filter?.id,
	filterKind: input.filter?.kind ?? "exercises",
});
export const fitnessRecordedQuery = createRyotQuery(({ client }) =>
	client.data.query(fitnessRecordedRecipe(client.pluginIdentity(PLUGIN_PACKAGE_ID)), {}),
);
export const analyticsSummaryQuery = createComparedQuery<AnalyticsInput, AnalyticsTotals>(
	({ input, query, selection, comparison }) =>
		query(
			fitnessAnalyticsTotalsRecipe({ reference: input.reference }),
			{ ...reportingArguments(selection, comparison), ...filteredArguments(input) },
			undefined,
			(data) => data,
		),
);

const workoutTrendRequest = (
	{
		input,
		query,
		selection,
		comparison,
	}: Parameters<Parameters<typeof createComparedQuery<AnalyticsInput, AnalyticsTrend>>[0]>[0],
	metric: FitnessAnalyticsMetric,
	consistency?: true,
) =>
	query(
		fitnessAnalyticsTrendRecipe({ reference: input.reference }),
		{
			...reportingArguments(selection, comparison),
			...filteredArguments(input),
			metric,
			consistency,
		},
		undefined,
		(data, reporting) => ({
			...data,
			metric,
			grouping: reporting.grouping,
			period: comparison === "previous" ? reporting.previous : reporting.current,
		}),
	);

export const analyticsTrendQuery = createComparedQuery<
	AnalyticsInput & { readonly metric: FitnessAnalyticsMetric },
	AnalyticsTrend
>((request) => workoutTrendRequest(request, request.input.metric));

export const workoutStartsByHourQuery = createReportedQuery<AnalyticsInput, WorkoutHours>(
	({ input, query, selection, comparison }) =>
		query(
			fitnessWorkoutStartsByHourRecipe({ reference: input.reference }),
			{ ...reportingArguments(selection, comparison), ...filteredArguments(input) },
			undefined,
			(data) => data,
		),
);

export const analyticsConsistencyQuery = createConsistencyQuery<AnalyticsInput, AnalyticsTrend>(
	(request) => workoutTrendRequest(request, "workouts", true),
);

export const analyticsWorkoutsQuery = createReportedPageQuery<AnalyticsInput, AnalyticsWorkouts>(
	({ input, after, query, selection, comparison }) =>
		query(
			fitnessAnalyticsWorkoutsRecipe({ reference: input.reference }),
			{ ...reportingArguments(selection, comparison), ...filteredArguments(input) },
			{ pages: { workouts: { after } } },
			(data) => data,
		),
);

export const measurementTrendQuery = createComparedQuery<MeasurementInput, MeasurementTrend>(
	({ input, query, selection, comparison }) =>
		query(
			fitnessMeasurementTrendRecipe({ reference: input.reference }),
			{ ...reportingArguments(selection, comparison), metricId: input.metricId },
			undefined,
			(data, reporting) => ({
				points: data.points,
				metricId: input.metricId,
				grouping: reporting.grouping,
				period: comparison === "previous" ? reporting.previous : reporting.current,
			}),
		),
);

export const analyticsRankingQuery = createReportedPageQuery<
	AnalyticsInput & { readonly kind: "targets" | "equipment" | "exercises" },
	AnalyticsRanking
>(({ input, after, query, selection, comparison }) =>
	query(
		historicalFitnessRankingRecipe({ reference: input.reference }),
		{ ...reportingArguments(selection, comparison), ...filteredArguments(input), kind: input.kind },
		{ pages: { [input.kind]: { after } } },
		(data) => data,
	),
);

export const measurementReadingsQuery = createReportedPageQuery<
	MeasurementInput,
	MeasurementReadings
>(({ input, after, query, selection, comparison }) =>
	query(
		fitnessMeasurementReadingsRecipe({ reference: input.reference }),
		{ ...reportingArguments(selection, comparison), metricId: input.metricId },
		{ pages: { readings: { after } } },
		(data) => data,
	),
);

export const analyticsMeasurementMetricsQuery = createRyotQuery<
	Pick<AnalyticsInput, "reference"> & { readonly after: string | undefined },
	MeasurementMetrics
>(({ input, client }) =>
	client.data.query(
		measurementSummaryRecipe({ reference: input.reference }),
		{},
		{ pages: { metrics: { after: input.after } } },
	),
);
