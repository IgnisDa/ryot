import { Schema } from "@ryot-io/plugin-kit/effect";
import {
	column,
	defineRecipe,
	descending,
	eq,
	eventSchemaPredicate,
	join,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";

import {
	fitnessAnalyticsTotalsRecipe,
	fitnessAnalyticsTrendRecipe,
	fitnessAnalyticsWorkoutsRecipe,
	historicalFitnessRankingRecipe,
} from "../shared/analytics-recipes";
import { exerciseDetailsRecipe } from "../shared/exercise-details-recipes";
import { recentPersonalBestsRecipe } from "../shared/home-recipes";
import { measurementSeriesRecipe, measurementSummaryRecipe } from "../shared/measurement-recipes";
import { workoutDetailRecipe } from "../shared/query-recipes";

const reference = { kind: "self" } as const;
const personalBests = recentPersonalBestsRecipe({ reference }).document.queries.recent;
if (personalBests?.output.type !== "rows") {
	throw new Error("Personal bests recipe must declare a recent rows query");
}
const recentEvent = table("event", "recentEvent");
const recentItem = table("entity", "recentItem");
export const fitnessDeclaredQueries = {
	"latest-workout": {
		kind: "document" as const,
		title: "Read the most recent completed workout",
		description: "Return the most recent completed workout for Home.",
		document: defineRecipe({
			queries: {
				latest: selectedRows(recentEvent, {
					limit: 1,
					orderBy: [
						descending(column(recentEvent, "occurredAt")),
						descending(column(recentEvent, "id")),
					],
					where: eventSchemaPredicate(
						recentEvent,
						recentItem,
						"workout",
						"workout-completed",
						reference,
					),
					joins: [
						join(
							"inner",
							recentItem,
							eq(column(recentEvent, "entityId"), column(recentItem, "id")),
						),
					],
					selection: {
						name: selectedField(column(recentItem, "name"), Schema.String),
						entityId: selectedField(column(recentItem, "id"), Schema.String),
					},
				}),
			},
		}).document,
	},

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
	"analytics-trend": {
		kind: "document" as const,
		title: "Read workout trend",
		document: fitnessAnalyticsTrendRecipe({ reference }).document,
		description:
			"Group one workout or set metric by reporting calendar day, week, month, or year. Choose a metric and reporting period, with an optional recorded exercise, muscle, or equipment filter.",
	},
	"analytics-totals": {
		kind: "document" as const,
		title: "Summarize fitness totals",
		document: fitnessAnalyticsTotalsRecipe({ reference }).document,
		description:
			"Summarize workouts, sets, volume, repetitions, active time, energy, personal bests, and measurement activity in the selected or preceding comparison period. Missing measurements and processing state remain explicit.",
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
			"List the account's measurement metrics, such as body weight, with their IDs, keys, units, latest values, first and latest reading times, and pin times. Use these IDs with measurement-series and the measurement reading operations.",
	},
	"measurement-series": {
		kind: "document" as const,
		title: "Read measurement series",
		document: measurementSeriesRecipe({ reference }).document,
		description:
			"Read bucket averages and reading counts for up to two measurement metrics selected by metricIds over a reporting period. Submit additional selected metrics in separate requests. All-time series choose a bounded grouping from the first recorded reading.",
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
};
