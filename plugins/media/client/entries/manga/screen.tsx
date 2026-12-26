import { mangaRecipes } from "../../../shared/manga-recipes";
import { mediaActivityProfiles } from "../../../shared/media-activity-profiles";
import type {
	MediaActivityEventOf,
	MediaPresentationDataOf,
	MediaSummaryOf,
} from "../../../shared/media-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { mediaFlatActivityCopy, mediaListStateDetail } from "../../media/activity-copy";
import { mediaActivityCountFigure } from "../../media/activity-timeline";
import { defineFlatMediaSchema } from "../../media/flat-schema";
import { mediaCountFact, mediaCountLabels, type MediaSummaryFact } from "../../media/summary-state";
import type { MediaCopy } from "../../messages";

type MangaSummary = MediaSummaryOf<typeof mangaRecipes>;

type MangaPresentation = MediaPresentationDataOf<typeof mangaRecipes>;

type MangaListStateSnapshot = Pick<
	Extract<MediaActivityEventOf<typeof mangaRecipes>, { readonly kind: "media" }>,
	"listState"
>;

const mangaSummaryFacts = (manga: MangaSummary, { text }: MediaCopy): readonly MediaSummaryFact[] =>
	[
		mediaCountFact(text, manga.chapters, "chapter"),
		mediaCountFact(text, manga.volumes, "volume"),
	].filter((fact) => fact !== undefined);

const mangaPresentationFacts = (manga: MangaPresentation, { text }: MediaCopy) =>
	mediaCountLabels(text, manga.chapters, "chapter");

export const mangaSchema = defineFlatMediaSchema({
	recipes: mangaRecipes,
	facts: mangaSummaryFacts,
	aspect: mediaSchemaAspects.manga,
	logActivity: mediaActivityProfiles.manga,
	presentationFacts: mangaPresentationFacts,
	measureFigure: { value: mediaActivityCountFigure, label: catalogMessage("property.chapters") },
	creditCopy: {
		notice: catalogMessage("credits.notice.manga"),
		companies: catalogMessage("credits.publishers"),
		people: catalogMessage("credits.authors-artists"),
	},
	activityCopy: (copy) =>
		mediaFlatActivityCopy<MangaListStateSnapshot>(copy, {
			...mediaActivityProfiles.manga,
			snapshot: { source: "anilist", detail: mediaListStateDetail },
		}),
});

export default mangaSchema.page;
