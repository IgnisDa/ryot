import { catalogMessage } from "./messages.generated";
import { PLUGIN_PACKAGE_ID } from "./plugin-identity";

export const publishedPeriods = {
	label: catalogMessage("publishing.period"),
	choices: [
		{ value: "rolling-30", label: catalogMessage("publishing.period.rolling-30") },
		{ value: "this-month", label: catalogMessage("publishing.period.this-month") },
		{ value: "this-year", label: catalogMessage("publishing.period.this-year") },
		{ value: "previous-year", label: catalogMessage("publishing.period.previous-year") },
		{ value: "all-time", label: catalogMessage("publishing.period.all-time") },
	],
} as const;
const publishedMetrics = {
	measured: true,
	label: catalogMessage("publishing.metric"),
	choices: [
		{ value: "titleCompletions", label: catalogMessage("analytics.metric.titles-completed") },
		{ value: "episodeCompletions", label: catalogMessage("analytics.metric.episodes-finished") },
		{ value: "activeObservations", label: catalogMessage("analytics.metric.activity-entries") },
		{ unit: "minutes", value: "minutesKnown", label: catalogMessage("publishing.metric.time") },
	],
} as const;

/** The trend a page can show, and what can be chosen about it. */
export const sharedTrend = {
	offered: { range: publishedPeriods, metric: publishedMetrics },
	query: { scope: "system", query: "totals-trend", packageId: PLUGIN_PACKAGE_ID },
} as const;
