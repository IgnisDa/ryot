import { bookRecipes } from "../../../shared/book-recipes";
import { mediaActivityProfiles } from "../../../shared/media-activity-profiles";
import type { MediaPresentationDataOf, MediaSummaryOf } from "../../../shared/media-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { mediaFlatActivityCopy } from "../../media/activity-copy";
import { mediaActivityCountFigure } from "../../media/activity-timeline";
import { defineFlatMediaSchema } from "../../media/flat-schema";
import { mediaCountFact, mediaCountLabels, type MediaSummaryFact } from "../../media/summary-state";
import type { MediaCopy } from "../../messages";

type BookSummary = MediaSummaryOf<typeof bookRecipes>;

type BookPresentation = MediaPresentationDataOf<typeof bookRecipes>;

const bookSummaryFacts = (book: BookSummary, { text }: MediaCopy): readonly MediaSummaryFact[] =>
	[
		mediaCountFact(text, book.pages, "page"),
		book.isCompilation === true
			? { inline: true, label: text("fact.compilation"), value: text("fact.compilation") }
			: undefined,
	].filter((fact) => fact !== undefined);

const bookPresentationFacts = (book: BookPresentation, { text }: MediaCopy) =>
	mediaCountLabels(text, book.pages, "page");

export const bookSchema = defineFlatMediaSchema({
	recipes: bookRecipes,
	facts: bookSummaryFacts,
	aspect: mediaSchemaAspects.book,
	logActivity: mediaActivityProfiles.book,
	presentationFacts: bookPresentationFacts,
	group: { actionLabel: catalogMessage("group.view-series") },
	activityCopy: (copy) => mediaFlatActivityCopy(copy, mediaActivityProfiles.book),
	measureFigure: { value: mediaActivityCountFigure, label: catalogMessage("property.pages") },
	creditCopy: {
		notice: catalogMessage("credits.notice.book"),
		companies: catalogMessage("credits.publishers"),
		people: catalogMessage("credits.authors-contributors"),
	},
});

export default bookSchema.page;
