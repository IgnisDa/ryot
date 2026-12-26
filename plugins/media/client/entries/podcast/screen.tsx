import { mediaActivityProfiles } from "../../../shared/media-activity-profiles";
import type {
	MediaActivityOf,
	MediaPresentationDataOf,
	MediaSummaryOf,
} from "../../../shared/media-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import { podcastRecipes } from "../../../shared/podcast-recipes";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { mediaEpisodicActivityCopy } from "../../media/activity-copy";
import {
	type MediaEpisodicCoverage,
	mediaEpisodicCoveragePercent,
} from "../../media/episodic-activity-state";
import { defineEpisodicMediaSchema } from "../../media/episodic-schema";
import {
	explicitLanguageFact,
	explicitLanguageLabel,
	mediaCountFact,
	mediaCountLabel,
	type MediaSummaryFact,
} from "../../media/summary-state";
import { type MediaCopy, mediaMetadata } from "../../messages";
import { podcastEpisodeOriginLabel, PodcastEpisodesTab } from "../../podcast/episodes";

type PodcastSummary = MediaSummaryOf<typeof podcastRecipes>;

type PodcastPresentation = MediaPresentationDataOf<typeof podcastRecipes>;

const podcastActivityCoverage = (
	result: MediaActivityOf<typeof podcastRecipes>,
): MediaEpisodicCoverage => {
	const [episodes] = result.coverage;
	if (episodes === undefined) {
		return { rows: [], headline: result.headline };
	}
	return {
		headline: result.headline,
		rows: [
			{
				key: episodes.id,
				total: episodes.episodeTotal,
				watched: episodes.watchedTotal,
				label: catalogMessage("property.episodes"),
				percent: mediaEpisodicCoveragePercent(episodes.watchedTotal, episodes.episodeTotal),
			},
		],
	};
};

const podcastSummaryFacts = (
	podcast: PodcastSummary,
	{ text }: MediaCopy,
): readonly MediaSummaryFact[] =>
	[
		mediaCountFact(text, podcast.totalEpisodes, "episode"),
		explicitLanguageFact(text, podcast.explicitLanguage),
	].filter((fact) => fact !== undefined);

const podcastPresentationFacts = (podcast: PodcastPresentation, { text }: MediaCopy) => [
	...(podcast.productionStatus === null ? [] : [podcast.productionStatus]),
	...explicitLanguageLabel(text, podcast.explicitLanguage),
];

const podcastPresentationDetail = (podcast: PodcastPresentation, { t, text }: MediaCopy) => {
	if (podcast.airedEpisodes === 0) {
		return undefined;
	}
	return mediaMetadata(t, [
		mediaCountLabel(text, podcast.airedEpisodes, "aired_episode"),
		podcast.watchedEpisodes === 0
			? undefined
			: text("podcast.played", { count: podcast.watchedEpisodes }),
		podcast.inProgressEpisodes === 0
			? undefined
			: text("count.in-progress", { count: podcast.inProgressEpisodes }),
	]);
};

export const podcastSchema = defineEpisodicMediaSchema({
	recipes: podcastRecipes,
	facts: podcastSummaryFacts,
	EpisodesTab: PodcastEpisodesTab,
	coverage: podcastActivityCoverage,
	aspect: mediaSchemaAspects.podcast,
	episodeOrigin: podcastEpisodeOriginLabel,
	logActivity: mediaActivityProfiles.podcast,
	presentationFacts: podcastPresentationFacts,
	presentationDetail: podcastPresentationDetail,
	episodeOrder: (episode) => [episode.episodeNumber],
	activityCopy: (copy) =>
		mediaEpisodicActivityCopy(copy.text, { ...mediaActivityProfiles.podcast, watched: "played" }),
	creditCopy: {
		people: catalogMessage("credits.hosts-guests"),
		notice: catalogMessage("credits.notice.podcast"),
		companies: catalogMessage("credits.networks-publishers"),
	},
});

export default podcastSchema.page;
