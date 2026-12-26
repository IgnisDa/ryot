import type { PluginQueryPublishing } from "@ryot-io/plugin-kit/manifest";

import {
	fitnessAnalyticsTotalsRecipe,
	fitnessAnalyticsTrendRecipe,
	fitnessAnalyticsWorkoutsRecipe,
	historicalFitnessRankingRecipe,
} from "../shared/analytics-recipes";
import { exerciseDetailsRecipe } from "../shared/exercise-details-recipes";
import { recentPersonalBestsRecipe } from "../shared/home-recipes";
import { measurementSeriesRecipe, measurementSummaryRecipe } from "../shared/measurement-recipes";
import { catalogMessage } from "../shared/messages.generated";
import { templateExercisesRecipe, workoutDetailRecipe } from "../shared/query-recipes";
import { publishedPeriods, sharedTrend } from "../shared/shared-trend";

const reference = { kind: "self" } as const;
const personalBests = recentPersonalBestsRecipe({ reference }).document.queries.recent;
if (personalBests?.output.type !== "rows") {
	throw new Error("Personal bests recipe must declare a recent rows query");
}

export const fitnessDeclaredQueries = {
	"workout-detail": {
		title: "Read workout",
		kind: "document" as const,
		document: workoutDetailRecipe({ reference }).document,
		description:
			"Read one workout by entityId, including its recorded start and end times, notes, energy, and linked workout template.",
	},
	workouts: {
		title: "List workouts",
		kind: "document" as const,
		document: fitnessAnalyticsWorkoutsRecipe({ reference }).document,
		description:
			"Read workouts in a reporting period, newest first. Optionally restrict the workouts to a recorded exercise, muscle, or equipment item. Page workouts for older results.",
	},
	"exercise-history": {
		kind: "document" as const,
		title: "Read exercise history",
		document: exerciseDetailsRecipe({ reference }).document,
		description:
			"Read one exercise by exerciseId, including its recorded workout history, personal bests, notes, lifetime totals, and monthly activity in the account's reporting time zone.",
	},
	"analytics-ranking": {
		kind: "document" as const,
		title: "Rank muscles, equipment or exercises",
		document: historicalFitnessRankingRecipe({ reference }).document,
		description:
			"Rank recorded muscles, equipment, or exercises by weighted set counts in a reporting period. Muscles retain primary and secondary weighting. Page the query named by kind: targets, equipment, or exercises.",
	},
	"measurement-metrics": {
		kind: "document" as const,
		title: "List measurement metrics",
		document: measurementSummaryRecipe({ reference }).document,
		description:
			"List the account's measurement metrics, such as body weight, latest reading first, with their IDs, keys, units, latest values, first and latest reading times, and pin times. Use these IDs with measurement-series and the measurement reading operations.",
	},
	"personal-bests": {
		kind: "document" as const,
		title: "Read recent personal bests",
		document: {
			parameters: { fields: {} },
			queries: {
				recent: { ...personalBests, output: { ...personalBests.output, pagination: { limit: 5 } } },
			},
		},
		description:
			"Read the most recent recorded sets awarded personal bests, including exercise names and recorded measurements. Set pages.recent.limit to choose how many results to return.",
	},
	"template-exercises": {
		kind: "document" as const,
		title: "Read a workout template's exercises",
		document: templateExercisesRecipe({ reference }).document,
		description: "Read the exercises of one workout template by templateId, in workout order.",
		publishing: {
			kind: "part",
			about: "item",
			included: true,
			output: "exercises",
			parameter: "templateId",
			entitySchemaSlugs: ["workout-template"],
			label: catalogMessage("property.exercises"),
		} satisfies PluginQueryPublishing,
	},
	[sharedTrend.query.query]: {
		kind: "document" as const,
		title: "Read workout trend",
		document: fitnessAnalyticsTrendRecipe({ reference }).document,
		description:
			"Group one workout or set metric by reporting calendar day, week, month, or year. Choose a metric and reporting period, with an optional recorded exercise, muscle, or equipment filter.",
		publishing: {
			mark: "bar",
			category: "at",
			kind: "series",
			measure: "value",
			output: "workoutTrend",
			fixed: { grouping: "auto" },
			offered: sharedTrend.offered,
			label: catalogMessage("publishing.trend"),
		} satisfies PluginQueryPublishing,
	},
	"measurement-series": {
		kind: "document" as const,
		title: "Read measurement series",
		document: measurementSeriesRecipe({ reference }).document,
		description:
			"Read bucket averages and reading counts for up to two measurement metrics selected by metricIds over a reporting period. Submit additional selected metrics in separate requests. All-time series choose a bounded grouping from the first recorded reading.",
		publishing: {
			mark: "line",
			category: "at",
			kind: "series",
			measure: "value",
			output: "averages",
			fixed: { grouping: "auto" },
			offered: { range: publishedPeriods },
			label: catalogMessage("publishing.measurement"),
			item: { parameter: "metricIds", entitySchemaSlug: "measurement-metric" },
		} satisfies PluginQueryPublishing,
	},
	"analytics-totals": {
		kind: "document" as const,
		title: "Summarize fitness totals",
		document: fitnessAnalyticsTotalsRecipe({ reference }).document,
		description:
			"Summarize workouts, sets, volume, repetitions, active time, energy, personal bests, and measurement activity in the selected or preceding comparison period. Missing measurements and processing state remain explicit.",
		publishing: {
			kind: "totals",
			offered: { range: publishedPeriods },
			label: catalogMessage("publishing.totals"),
			measures: [
				{
					key: "workouts",
					output: "workouts",
					label: catalogMessage("publishing.metric.workouts"),
				},
				{
					unit: "seconds",
					output: "workouts",
					key: "activeDuration",
					label: catalogMessage("publishing.metric.active-time"),
				},
				{ key: "sets", output: "sets", label: catalogMessage("property.sets") },
				{ output: "sets", key: "personalBests", label: catalogMessage("property.personal-bests") },
			],
		} satisfies PluginQueryPublishing,
	},
};
