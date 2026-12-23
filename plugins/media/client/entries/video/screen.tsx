import type { Formatters } from "@ryot-io/plugin-client-sdk/react";
import { formatClock } from "@ryot-io/plugin-ui-sdk";

import type { MediaPresentationDataOf, MediaSummaryOf } from "../../../shared/media-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { videoRecipes } from "../../../shared/video-recipes";
import { mediaFlatActivityCopy } from "../../media/activity-copy";
import { mediaActivityLogger } from "../../media/activity-log/state";
import { mediaActivityTimeLabel } from "../../media/activity-timeline";
import { defineFlatMediaSchema } from "../../media/flat-schema";
import { mediaSourceLinks, type MediaSummaryFact } from "../../media/summary-state";
import type { MediaCopy } from "../../messages";
import { VideoChaptersSection, VideoTagsSection } from "./sections";

type VideoSummary = MediaSummaryOf<typeof videoRecipes>;

type VideoPresentation = MediaPresentationDataOf<typeof videoRecipes>;

const compactCount = (formatters: Formatters, count: number) =>
	formatters.number({ notation: "compact", maximumFractionDigits: 1 }).format(count);

const videoSummaryFacts = (
	video: VideoSummary,
	{ text, formatters }: MediaCopy,
): readonly MediaSummaryFact[] =>
	[
		video.creatorName === null
			? undefined
			: { inline: true, value: video.creatorName, label: text("property.creator") },
		video.duration === null
			? undefined
			: { inline: true, label: text("fact.length"), value: formatClock(video.duration) },
		video.viewCount === null
			? undefined
			: { label: text("property.view-count"), value: compactCount(formatters, video.viewCount) },
		video.likeCount === null
			? undefined
			: { label: text("property.like-count"), value: compactCount(formatters, video.likeCount) },
	].filter((fact) => fact !== undefined);

const videoPresentationFacts = (video: VideoPresentation) => [
	...(video.creatorName === null ? [] : [video.creatorName]),
	...(video.duration === null ? [] : [formatClock(video.duration)]),
];

export const videoSchema = defineFlatMediaSchema({
	recipes: videoRecipes,
	links: mediaSourceLinks,
	facts: videoSummaryFacts,
	aspect: mediaSchemaAspects.video,
	presentationFacts: videoPresentationFacts,
	logActivity: mediaActivityLogger("video", { verb: "watch", kind: "video" }),
	overviewTrailing: ({ summary }) => <VideoTagsSection tags={summary.tags ?? []} />,
	activityCopy: (copy) => mediaFlatActivityCopy(copy, { verb: "watch", kind: "video" }),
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
