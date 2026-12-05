import { Schema } from "@ryot-app/plugin-kit/effect";

import { ConsumptionAllocation } from "./consumption-allocation";

const Measure = Schema.Struct({
	recorded: Schema.Finite,
	missing: Schema.Boolean,
	estimated: Schema.Finite,
	supersededEstimate: Schema.Boolean,
});
export const ConsumptionContribution = Schema.Struct({
	titleCompletions: Schema.Int,
	episodeCompletions: Schema.Int,
	activeObservation: Schema.Boolean,
	pages: Schema.optionalKey(Measure),
	minutes: Schema.optionalKey(Measure),
	volumes: Schema.optionalKey(Measure),
	episodes: Schema.optionalKey(Measure),
	chapters: Schema.optionalKey(Measure),
	attribution: ConsumptionAllocation.fields.attribution,
});
export const consumptionContribution = (
	allocation: ConsumptionAllocation,
): typeof ConsumptionContribution.Type => ({
	attribution: allocation.attribution,
	titleCompletions: allocation.titleCompletions,
	activeObservation: allocation.activeObservation,
	episodeCompletions: allocation.episodeCompletions,
	...Object.fromEntries(allocation.quantities.map(({ unit, ...measure }) => [unit, measure])),
});

export const consumptionEventSlugs = [
	"progress",
	"complete",
	"item-complete",
	"dropped",
	"on_hold",
] as const;
