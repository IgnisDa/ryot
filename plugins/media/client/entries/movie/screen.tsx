import { mediaActivityProfiles } from "../../../shared/media-activity-profiles";
import type { MediaPresentationDataOf, MediaSummaryOf } from "../../../shared/media-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import { movieRecipes } from "../../../shared/movie-recipes";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { mediaFlatActivityCopy } from "../../media/activity-copy";
import { mediaActivityTimeLabel } from "../../media/activity-timeline";
import { defineFlatMediaSchema } from "../../media/flat-schema";
import { mediaWatchProvidersTrailing } from "../../media/overview";
import {
	mediaDurationFact,
	mediaDurationLabels,
	mediaLanguageFact,
	type MediaSummaryFact,
} from "../../media/summary-state";
import { mediaTrailersLeading } from "../../media/trailers";
import type { MediaCopy } from "../../messages";

type MovieSummary = MediaSummaryOf<typeof movieRecipes>;

type MoviePresentation = MediaPresentationDataOf<typeof movieRecipes>;

const movieSummaryFacts = (movie: MovieSummary, copy: MediaCopy): readonly MediaSummaryFact[] =>
	[
		mediaLanguageFact(copy, movie.originalLanguage),
		mediaDurationFact(copy, movie.runtime, copy.text("property.runtime")),
	].filter((fact) => fact !== undefined);

const moviePresentationFacts = (movie: MoviePresentation, { formatters }: MediaCopy) =>
	mediaDurationLabels(formatters, movie.runtime);

export const movieSchema = defineFlatMediaSchema({
	recipes: movieRecipes,
	facts: movieSummaryFacts,
	aspect: mediaSchemaAspects.movie,
	overviewLeading: mediaTrailersLeading,
	logActivity: mediaActivityProfiles.movie,
	presentationFacts: moviePresentationFacts,
	group: { actionLabel: catalogMessage("group.view-movie-series") },
	overviewTrailing: mediaWatchProvidersTrailing((summary) => summary),
	activityCopy: (copy) => mediaFlatActivityCopy(copy, mediaActivityProfiles.movie),
	measureFigure: { value: mediaActivityTimeLabel, label: catalogMessage("activity.figure-time") },
	creditCopy: {
		people: catalogMessage("credits.cast-crew"),
		notice: catalogMessage("credits.notice.movie"),
		companies: catalogMessage("credits.production-companies"),
	},
});

export default movieSchema.page;
