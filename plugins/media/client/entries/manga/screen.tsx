import { mangaRecipes } from "../../../shared/manga-recipes";
import type {
	MediaActivityEventOf,
	MediaPresentationDataOf,
	MediaSummaryOf,
} from "../../../shared/media-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import { mediaFlatActivityCopy, mediaListStateDetail } from "../../media/activity-copy";
import { mediaActivityLogger } from "../../media/activity-log/state";
import { mediaActivityCountFigure } from "../../media/activity-timeline";
import { defineFlatMediaSchema } from "../../media/flat-schema";
import { mediaCountFact, mediaCountLabels, type MediaSummaryFact } from "../../media/summary-state";
import type { MediaCopy } from "../../messages";
import { mediaSchemaAspects } from "../../schema-aspects";

type MangaSummary = MediaSummaryOf<typeof mangaRecipes>;

type MangaPresentation = MediaPresentationDataOf<typeof mangaRecipes>;

type MangaListStateSnapshot = Pick<
	Extract<MediaActivityEventOf<typeof mangaRecipes>, { readonly kind: "media" }>,
	"listState"
>;

const mangaSummaryFacts = (manga: MangaSummary, { text }: MediaCopy): readonly MediaSummaryFact[] =>
	[
		mediaCountFact(text, manga.chapters, "chapter", "book-open"),
		mediaCountFact(text, manga.volumes, "volume", "layers"),
	].filter((fact) => fact !== undefined);

const mangaPresentationFacts = (manga: MangaPresentation, { text }: MediaCopy) =>
	mediaCountLabels(text, manga.chapters, "chapter");

export const mangaSchema = defineFlatMediaSchema({
	recipes: mangaRecipes,
	facts: mangaSummaryFacts,
	aspect: mediaSchemaAspects.manga,
	presentationFacts: mangaPresentationFacts,
	logActivity: mediaActivityLogger("manga", { verb: "read", kind: "manga" }),
	measureFigure: { value: mediaActivityCountFigure, label: catalogMessage("property.chapters") },
	creditCopy: {
		notice: catalogMessage("credits.notice.manga"),
		companies: catalogMessage("credits.publishers"),
		people: catalogMessage("credits.authors-artists"),
	},
	activityCopy: (copy) =>
		mediaFlatActivityCopy<MangaListStateSnapshot>(copy, {
			verb: "read",
			kind: "manga",
			snapshot: { source: "anilist", detail: mediaListStateDetail },
		}),
});

export default mangaSchema.page;
