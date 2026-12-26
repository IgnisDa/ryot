import { formatDate } from "@ryot-io/plugin-ui-sdk/datetime";

import { animeRecipes } from "../../../shared/anime-recipes";
import { mediaActivityProfiles } from "../../../shared/media-activity-profiles";
import type {
	MediaActivityEventOf,
	MediaPresentationDataOf,
	MediaSummaryOf,
} from "../../../shared/media-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { animeAiringTrailing, animeUpcomingEpisodes } from "../../anime/sections";
import { mediaFlatActivityCopy, mediaListStateDetail } from "../../media/activity-copy";
import { mediaActivityCountFigure } from "../../media/activity-timeline";
import { defineFlatMediaSchema } from "../../media/flat-schema";
import { mediaCountFact, mediaCountLabels, type MediaSummaryFact } from "../../media/summary-state";
import { mediaTrailersLeading } from "../../media/trailers";
import type { MediaCopy } from "../../messages";

type AnimeSummary = MediaSummaryOf<typeof animeRecipes>;

type AnimePresentation = MediaPresentationDataOf<typeof animeRecipes>;

type AnimeListStateSnapshot = Pick<
	Extract<MediaActivityEventOf<typeof animeRecipes>, { readonly kind: "media" }>,
	"listState"
>;

const animeSummaryFacts = (
	anime: AnimeSummary,
	{ text, formatters }: MediaCopy,
): readonly MediaSummaryFact[] => {
	const [next] = animeUpcomingEpisodes(anime.airingSchedule);
	return [
		next === undefined
			? undefined
			: { label: text("fact.next-episode"), value: formatDate(formatters, "date", next.airingAt) },
		mediaCountFact(text, anime.episodes, "episode"),
	].filter((fact) => fact !== undefined);
};

const animePresentationFacts = (anime: AnimePresentation, { text }: MediaCopy) =>
	mediaCountLabels(text, anime.episodes, "episode");

export const animeSchema = defineFlatMediaSchema({
	recipes: animeRecipes,
	facts: animeSummaryFacts,
	aspect: mediaSchemaAspects.anime,
	overviewLeading: mediaTrailersLeading,
	overviewTrailing: animeAiringTrailing,
	logActivity: mediaActivityProfiles.anime,
	presentationFacts: animePresentationFacts,
	measureFigure: { value: mediaActivityCountFigure, label: catalogMessage("property.episodes") },
	creditCopy: {
		people: catalogMessage("credits.cast-crew"),
		companies: catalogMessage("credits.studios"),
		notice: catalogMessage("credits.notice.anime"),
	},
	activityCopy: (copy) =>
		mediaFlatActivityCopy<AnimeListStateSnapshot>(copy, {
			...mediaActivityProfiles.anime,
			snapshot: { source: "anilist", detail: mediaListStateDetail },
		}),
});

export default animeSchema.page;
