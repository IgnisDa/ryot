import { audiobookRecipes } from "../../../shared/audiobook-recipes";
import { mediaActivityProfiles } from "../../../shared/media-activity-profiles";
import type { MediaPresentationDataOf, MediaSummaryOf } from "../../../shared/media-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { mediaFlatActivityCopy } from "../../media/activity-copy";
import { mediaActivityTimeLabel } from "../../media/activity-timeline";
import { defineFlatMediaSchema } from "../../media/flat-schema";
import {
	mediaDurationFact,
	mediaDurationLabels,
	type MediaSummaryFact,
} from "../../media/summary-state";
import type { MediaCopy } from "../../messages";

type AudiobookSummary = MediaSummaryOf<typeof audiobookRecipes>;

type AudiobookPresentation = MediaPresentationDataOf<typeof audiobookRecipes>;

const audiobookSummaryFacts = (
	audiobook: AudiobookSummary,
	copy: MediaCopy,
): readonly MediaSummaryFact[] =>
	[mediaDurationFact(copy, audiobook.runtime, copy.text("fact.length"))].filter(
		(fact) => fact !== undefined,
	);

const audiobookPresentationFacts = (audiobook: AudiobookPresentation, { formatters }: MediaCopy) =>
	mediaDurationLabels(formatters, audiobook.runtime);

export const audiobookSchema = defineFlatMediaSchema({
	recipes: audiobookRecipes,
	facts: audiobookSummaryFacts,
	aspect: mediaSchemaAspects.audiobook,
	logActivity: mediaActivityProfiles.audiobook,
	presentationFacts: audiobookPresentationFacts,
	group: { actionLabel: catalogMessage("group.view-series") },
	activityCopy: (copy) => mediaFlatActivityCopy(copy, mediaActivityProfiles.audiobook),
	measureFigure: { value: mediaActivityTimeLabel, label: catalogMessage("activity.figure-time") },
	creditCopy: {
		companies: catalogMessage("credits.publishers"),
		notice: catalogMessage("credits.notice.audiobook"),
		people: catalogMessage("credits.authors-narrators"),
	},
});

export default audiobookSchema.page;
