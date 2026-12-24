import type { MediaPresentationDataOf, MediaSummaryOf } from "../../../shared/media-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import { movieRecipes } from "../../../shared/movie-recipes";
import { originalLanguageFact } from "../../../shared/original-language";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { mediaFlatActivityCopy } from "../../media/activity-copy";
import { mediaActivityLoggers } from "../../media/activity-log/loggers";
import { mediaActivityTimeLabel } from "../../media/activity-timeline";
import { defineFlatMediaSchema } from "../../media/flat-schema";
import { mediaWatchProvidersTrailing } from "../../media/overview";
import {
	mediaDurationFact,
	mediaDurationLabels,
	type MediaSummaryFact,
} from "../../media/summary-state";
import { mediaTrailersLeading } from "../../media/trailers";
import type { MediaCopy } from "../../messages";

type MovieSummary = MediaSummaryOf<typeof movieRecipes>;

type MoviePresentation = MediaPresentationDataOf<typeof movieRecipes>;

const movieSummaryFacts = (movie: MovieSummary, copy: MediaCopy): readonly MediaSummaryFact[] =>
	[
		...originalLanguageFact(copy.text("property.original-language"), movie.originalLanguage),
		mediaDurationFact(copy, movie.runtime, copy.text("property.runtime")),
	].filter((fact) => fact !== undefined);

const moviePresentationFacts = (movie: MoviePresentation, { formatters }: MediaCopy) =>
	mediaDurationLabels(formatters, movie.runtime);

export const movieSchema = defineFlatMediaSchema({
	recipes: movieRecipes,
	facts: movieSummaryFacts,
	aspect: mediaSchemaAspects.movie,
	overviewLeading: mediaTrailersLeading,
	logActivity: mediaActivityLoggers.movie,
	presentationFacts: moviePresentationFacts,
	group: { actionLabel: catalogMessage("group.view-movie-series") },
	overviewTrailing: mediaWatchProvidersTrailing((summary) => summary),
	activityCopy: (copy) => mediaFlatActivityCopy(copy, { verb: "watch", kind: "movie" }),
	measureFigure: { value: mediaActivityTimeLabel, label: catalogMessage("activity.figure-time") },
	creditCopy: {
		people: catalogMessage("credits.cast-crew"),
		notice: catalogMessage("credits.notice.movie"),
		companies: catalogMessage("credits.production-companies"),
	},
});

export default movieSchema.page;
