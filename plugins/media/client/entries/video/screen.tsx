import { formatClock } from "@ryot-io/plugin-ui-sdk";

import type { MediaPresentationDataOf, MediaSummaryOf } from "../../../shared/media-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { videoRecipes } from "../../../shared/video-recipes";
import { mediaFlatActivityCopy } from "../../media/activity-copy";
import { mediaActivityLogger } from "../../media/activity-log/state";
import { mediaActivityTimeLabel } from "../../media/activity-timeline";
import { defineFlatMediaSchema } from "../../media/flat-schema";
import type { MediaSummaryFact } from "../../media/summary-state";
import type { MediaCopy } from "../../messages";

type VideoSummary = MediaSummaryOf<typeof videoRecipes>;

type VideoPresentation = MediaPresentationDataOf<typeof videoRecipes>;

const videoSummaryFacts = (video: VideoSummary, { text }: MediaCopy): readonly MediaSummaryFact[] =>
	[
		video.channelName === null
			? undefined
			: { inline: true, value: video.channelName, label: text("property.channel") },
		video.duration === null
			? undefined
			: { inline: true, label: text("fact.length"), value: formatClock(video.duration) },
	].filter((fact) => fact !== undefined);

const videoPresentationFacts = (video: VideoPresentation) => [
	...(video.channelName === null ? [] : [video.channelName]),
	...(video.duration === null ? [] : [formatClock(video.duration)]),
];

export const videoSchema = defineFlatMediaSchema({
	recipes: videoRecipes,
	facts: videoSummaryFacts,
	aspect: mediaSchemaAspects.video,
	presentationFacts: videoPresentationFacts,
	logActivity: mediaActivityLogger("video", { verb: "watch", kind: "video" }),
	activityCopy: (copy) => mediaFlatActivityCopy(copy, { verb: "watch", kind: "video" }),
	measureFigure: { value: mediaActivityTimeLabel, label: catalogMessage("activity.figure-time") },
	creditCopy: {
		people: catalogMessage("credits.creators"),
		notice: catalogMessage("credits.notice.video"),
		companies: catalogMessage("credits.companies"),
	},
});

export default videoSchema.page;
