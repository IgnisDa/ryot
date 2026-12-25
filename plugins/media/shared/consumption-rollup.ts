import type { PluginFoldRollup } from "@ryot-io/plugin-kit/schema";

import type { ConsumptionAmountUnit } from "./consumption-allocation";
import type { ConsumptionContribution } from "./consumption-projection";

const unitMeasures = <const Unit extends ConsumptionAmountUnit>(unit: Unit) =>
	[
		{ type: "count", name: `${unit}Known` },
		{ type: "count", name: `${unit}Missing` },
		{ type: "count", name: `${unit}Superseded` },
		{ type: "number", name: `${unit}Recorded` },
		{ type: "number", name: `${unit}Estimated` },
	] as const;

export const consumptionRollup = {
	slug: "consumption",
	dimensions: [
		{ type: "string", name: "mediaType" },
		{ type: "entity", name: "entityId" },
	],
	measures: [
		...unitMeasures("pages"),
		...unitMeasures("minutes"),
		...unitMeasures("volumes"),
		...unitMeasures("chapters"),
		{ type: "count", name: "activeObservations" },
		{ type: "count", name: "titleCompletions" },
		{ type: "number", name: "episodeCompletions" },
	],
} as const satisfies PluginFoldRollup;

type Quantity = Contribution[ConsumptionAmountUnit];
type Contribution = typeof ConsumptionContribution.Type;

const known = (quantity: Quantity) =>
	quantity === undefined || quantity.missing || quantity.supersededEstimate ? 0 : 1;
const counted = (flag: boolean | undefined) => (flag === true ? 1 : 0);
const bucket = ({ attribution }: Contribution) => {
	if (attribution.kind === "unknown") {
		return null;
	}
	return attribution.kind === "date" ? { date: attribution.value } : { instant: attribution.value };
};

/**
 * The `consumption` rollup row of one event's contribution: its media type and title, and its
 * reporting day from the contribution's attribution, so the row counts wherever the event would.
 * Episodes logged on their own and episodes counted on a title, as with anime, are one figure.
 */
export const consumptionRollupRow = (
	contribution: Contribution,
	event: { readonly entityId: string; readonly entitySchemaSlug: string },
) => {
	const { pages, minutes, volumes, episodes, chapters } = contribution;
	return {
		bucket: bucket(contribution),
		dimensions: { entityId: event.entityId, mediaType: event.entitySchemaSlug },
		measures: {
			pagesKnown: known(pages),
			minutesKnown: known(minutes),
			volumesKnown: known(volumes),
			chaptersKnown: known(chapters),
			pagesRecorded: pages?.recorded ?? 0,
			pagesMissing: counted(pages?.missing),
			pagesEstimated: pages?.estimated ?? 0,
			minutesRecorded: minutes?.recorded ?? 0,
			volumesRecorded: volumes?.recorded ?? 0,
			minutesMissing: counted(minutes?.missing),
			volumesMissing: counted(volumes?.missing),
			chaptersRecorded: chapters?.recorded ?? 0,
			minutesEstimated: minutes?.estimated ?? 0,
			volumesEstimated: volumes?.estimated ?? 0,
			chaptersMissing: counted(chapters?.missing),
			chaptersEstimated: chapters?.estimated ?? 0,
			titleCompletions: contribution.titleCompletions,
			pagesSuperseded: counted(pages?.supersededEstimate),
			minutesSuperseded: counted(minutes?.supersededEstimate),
			volumesSuperseded: counted(volumes?.supersededEstimate),
			chaptersSuperseded: counted(chapters?.supersededEstimate),
			activeObservations: counted(contribution.activeObservation),
			episodeCompletions:
				contribution.episodeCompletions + (episodes?.recorded ?? 0) + (episodes?.estimated ?? 0),
		},
	};
};
