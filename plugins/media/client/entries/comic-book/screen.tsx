import { comicBookFormatMessage } from "../../../shared/comic-book-format";
import { comicBookRecipes } from "../../../shared/comic-book-recipes";
import type { MediaPresentationDataOf, MediaSummaryOf } from "../../../shared/media-recipes";
import { catalogMessage } from "../../../shared/messages.generated";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { mediaFlatActivityCopy } from "../../media/activity-copy";
import { mediaActivityLoggers } from "../../media/activity-log/loggers";
import { mediaActivityCountFigure } from "../../media/activity-timeline";
import { defineFlatMediaSchema } from "../../media/flat-schema";
import { mediaCountFact, mediaCountLabels, type MediaSummaryFact } from "../../media/summary-state";
import type { MediaCopy } from "../../messages";

type ComicBookSummary = MediaSummaryOf<typeof comicBookRecipes>;

type ComicBookPresentation = MediaPresentationDataOf<typeof comicBookRecipes>;

const comicBookSummaryFacts = (
	comicBook: ComicBookSummary,
	{ text, local }: MediaCopy,
): readonly MediaSummaryFact[] =>
	[
		comicBook.format === null
			? undefined
			: { label: text("fact.format"), value: local(comicBookFormatMessage(comicBook.format)) },
		mediaCountFact(text, comicBook.pages, "page"),
	].filter((fact) => fact !== undefined);

const comicBookPresentationFacts = (
	comicBook: ComicBookPresentation,
	{ text, local }: MediaCopy,
) => [
	...(comicBook.format === null ? [] : [local(comicBookFormatMessage(comicBook.format))]),
	...mediaCountLabels(text, comicBook.pages, "page"),
];

export const comicBookSchema = defineFlatMediaSchema({
	recipes: comicBookRecipes,
	facts: comicBookSummaryFacts,
	aspect: mediaSchemaAspects["comic-book"],
	presentationFacts: comicBookPresentationFacts,
	logActivity: mediaActivityLoggers["comic-book"],
	group: { actionLabel: catalogMessage("group.view-series") },
	activityCopy: (copy) => mediaFlatActivityCopy(copy, { verb: "read", kind: "comic_book" }),
	measureFigure: { value: mediaActivityCountFigure, label: catalogMessage("property.pages") },
	creditCopy: {
		companies: catalogMessage("credits.publishers"),
		people: catalogMessage("credits.writers-artists"),
		notice: catalogMessage("credits.notice.comic-book"),
	},
});

export default comicBookSchema.page;
