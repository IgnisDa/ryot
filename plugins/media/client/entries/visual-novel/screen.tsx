import type { MediaPresentationDataOf, MediaSummaryOf } from "../../../shared/media-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { visualNovelRecipes } from "../../../shared/visual-novel-recipes";
import { mediaFlatActivityCopy } from "../../media/activity-copy";
import { mediaActivityLogger } from "../../media/activity-log/state";
import { mediaActivityTimeLabel } from "../../media/activity-timeline";
import { defineFlatMediaSchema } from "../../media/flat-schema";
import {
	mediaDurationFact,
	mediaDurationLabels,
	type MediaSummaryFact,
} from "../../media/summary-state";
import type { MediaCopy } from "../../messages";

type VisualNovelSummary = MediaSummaryOf<typeof visualNovelRecipes>;

type VisualNovelPresentation = MediaPresentationDataOf<typeof visualNovelRecipes>;

const visualNovelSummaryFacts = (
	visualNovel: VisualNovelSummary,
	copy: MediaCopy,
): readonly MediaSummaryFact[] =>
	[mediaDurationFact(copy, visualNovel.lengthMinutes, copy.text("fact.length"))].filter(
		(fact) => fact !== undefined,
	);

const visualNovelPresentationFacts = (
	visualNovel: VisualNovelPresentation,
	{ formatters }: MediaCopy,
) => mediaDurationLabels(formatters, visualNovel.lengthMinutes);

export const visualNovelSchema = defineFlatMediaSchema({
	recipes: visualNovelRecipes,
	facts: visualNovelSummaryFacts,
	aspect: mediaSchemaAspects["visual-novel"],
	presentationFacts: visualNovelPresentationFacts,
	logActivity: mediaActivityLogger("visual-novel", { verb: "read", kind: "visual_novel" }),
	activityCopy: (copy) => mediaFlatActivityCopy(copy, { verb: "read", kind: "visual_novel" }),
	measureFigure: { value: mediaActivityTimeLabel, label: catalogMessage("activity.figure-time") },
	creditCopy: {
		people: catalogMessage("credits.developers"),
		companies: catalogMessage("credits.publishers"),
		notice: catalogMessage("credits.notice.visual-novel"),
	},
});

export default visualNovelSchema.page;
