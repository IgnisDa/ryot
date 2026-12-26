import { mediaActivityProfiles } from "../../../shared/media-activity-profiles";
import type {
	MediaActivityOf,
	MediaPresentationDataOf,
	MediaSummaryOf,
} from "../../../shared/media-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { showRecipes } from "../../../shared/show-recipes";
import { mediaEpisodicActivityCopy } from "../../media/activity-copy";
import { seasonMessage } from "../../media/activity-log/episodes";
import {
	type MediaEpisodicCoverage,
	mediaEpisodicCoveragePercent,
} from "../../media/episodic-activity-state";
import { defineEpisodicMediaSchema } from "../../media/episodic-schema";
import { mediaWatchProvidersTrailing } from "../../media/overview";
import {
	mediaCountFact,
	mediaCountLabel,
	mediaLanguageFact,
	type MediaSummaryFact,
} from "../../media/summary-state";
import { mediaTrailersLeading } from "../../media/trailers";
import { type MediaCopy, mediaMetadata, type MediaText } from "../../messages";
import { ShowEpisodesTab } from "../../show/episodes";
import { isSpecialsSeason, seasonOrder, showEpisodeOriginLabel } from "../../show/episodes-state";

type ShowSummary = MediaSummaryOf<typeof showRecipes>;

type ShowActivity = MediaActivityOf<typeof showRecipes>;

type ShowCoverageRow = ShowActivity["coverage"][number];

type ShowPresentation = MediaPresentationDataOf<typeof showRecipes>;

const seasonCoverageRow = (season: ShowCoverageRow) => ({
	key: season.id,
	total: season.episodeTotal,
	watched: season.watchedTotal,
	label: seasonMessage(season.seasonNumber),
	percent: mediaEpisodicCoveragePercent(season.watchedTotal, season.episodeTotal),
});

export const showActivityCoverage = (result: ShowActivity): MediaEpisodicCoverage => {
	const ordered = [...result.coverage].sort(
		(left, right) => seasonOrder(left) - seasonOrder(right),
	);
	return { headline: result.headline, rows: ordered.map(seasonCoverageRow) };
};

const showSummaryFacts = (show: ShowSummary, copy: MediaCopy): readonly MediaSummaryFact[] =>
	[
		mediaLanguageFact(copy, show.originalLanguage),
		mediaCountFact(copy.text, show.totalSeasons, "season"),
		mediaCountFact(copy.text, show.totalEpisodes, "episode"),
	].filter((fact) => fact !== undefined);

const showPresentationFacts = (show: ShowPresentation) =>
	show.productionStatus === null ? [] : [show.productionStatus];

const episodeProgressLabel = (text: MediaText, show: ShowPresentation) => {
	if (show.airedEpisodes === 0) {
		return undefined;
	}
	if (show.watchedEpisodes === 0) {
		return mediaCountLabel(text, show.airedEpisodes, "aired_episode");
	}
	return text("show.aired-watched", { aired: show.airedEpisodes, watched: show.watchedEpisodes });
};

const showPresentationDetail = (show: ShowPresentation, { t, text }: MediaCopy) => {
	const progress = episodeProgressLabel(text, show);
	if (show.storedSeasons === 0 && progress === undefined) {
		return undefined;
	}
	return mediaMetadata(t, [
		show.storedSeasons === 0 ? undefined : mediaCountLabel(text, show.storedSeasons, "season"),
		progress,
		show.inProgressEpisodes === 0
			? undefined
			: text("count.in-progress", { count: show.inProgressEpisodes }),
	]);
};

export const showSchema = defineEpisodicMediaSchema({
	recipes: showRecipes,
	facts: showSummaryFacts,
	EpisodesTab: ShowEpisodesTab,
	coverage: showActivityCoverage,
	aspect: mediaSchemaAspects.show,
	episodeOrigin: showEpisodeOriginLabel,
	overviewLeading: mediaTrailersLeading,
	logActivity: mediaActivityProfiles.show,
	presentationFacts: showPresentationFacts,
	presentationDetail: showPresentationDetail,
	overviewTrailing: mediaWatchProvidersTrailing((summary) => summary),
	activityCopy: (copy) =>
		mediaEpisodicActivityCopy(copy.text, { ...mediaActivityProfiles.show, watched: "watched" }),
	episodeOrder: (episode) => [
		isSpecialsSeason(episode) ? 1 : 0,
		episode.seasonNumber,
		episode.episodeNumber,
	],
	creditCopy: {
		people: catalogMessage("credits.cast-crew"),
		notice: catalogMessage("credits.notice.movie"),
		companies: catalogMessage("credits.production-companies"),
	},
});

export default showSchema.page;
