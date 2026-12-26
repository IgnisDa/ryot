import { formatCompactNumber } from "@ryot-io/plugin-ui-sdk";

import { mediaActivityProfiles } from "../../../shared/media-activity-profiles";
import type { MediaPresentationDataOf, MediaSummaryOf } from "../../../shared/media-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { videoRecipes } from "../../../shared/video-recipes";
import { mediaFlatActivityCopy } from "../../media/activity-copy";
import { mediaActivityTimeLabel } from "../../media/activity-timeline";
import { defineFlatMediaSchema } from "../../media/flat-schema";
import {
	mediaLengthFact,
	mediaLengthLabels,
	mediaSourceLinks,
	type MediaSummaryFact,
} from "../../media/summary-state";
import type { MediaCopy } from "../../messages";
import { VideoChaptersSection, VideoTagsSection } from "./sections";

type VideoSummary = MediaSummaryOf<typeof videoRecipes>;

type VideoPresentation = MediaPresentationDataOf<typeof videoRecipes>;

const videoSummaryFacts = (video: VideoSummary, copy: MediaCopy): readonly MediaSummaryFact[] => {
	const { text, formatters } = copy;
	return [
		video.creatorName === null
			? undefined
			: { inline: true, value: video.creatorName, label: text("property.creator") },
		mediaLengthFact(copy, video.duration),
		video.viewCount === null
			? undefined
			: {
					label: text("property.view-count"),
					value: formatCompactNumber(formatters, video.viewCount),
				},
		video.likeCount === null
			? undefined
			: {
					label: text("property.like-count"),
					value: formatCompactNumber(formatters, video.likeCount),
				},
	].filter((fact) => fact !== undefined);
};

const videoPresentationFacts = (video: VideoPresentation) => [
	...(video.creatorName === null ? [] : [video.creatorName]),
	...mediaLengthLabels(video.duration),
];

export const videoSchema = defineFlatMediaSchema({
	recipes: videoRecipes,
	links: mediaSourceLinks,
	facts: videoSummaryFacts,
	aspect: mediaSchemaAspects.video,
	logActivity: mediaActivityProfiles.video,
	presentationFacts: videoPresentationFacts,
	activityCopy: (copy) => mediaFlatActivityCopy(copy, mediaActivityProfiles.video),
	overviewTrailing: ({ summary }) => <VideoTagsSection tags={summary.tags ?? []} />,
	measureFigure: { value: mediaActivityTimeLabel, label: catalogMessage("activity.figure-time") },
	overviewLeading: ({ compact, summary }) => (
		<VideoChaptersSection compact={compact} chapters={summary.chapters ?? []} />
	),
	creditCopy: {
		people: catalogMessage("credits.creators"),
		notice: catalogMessage("credits.notice.video"),
		companies: catalogMessage("credits.companies"),
	},
});

export default videoSchema.page;
