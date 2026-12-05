import { Schema } from "@ryot-app/plugin-kit/effect";

import { catalogMessage } from "./messages.generated";

export const comicBookFormats = [
	"single-issue",
	"one-shot",
	"annual-series",
	"limited-series",
	"trade-paperback",
	"hardcover",
	"graphic-novel",
	"omnibus",
	"digital-chapters",
] as const;

export const ComicBookFormat = Schema.Literals(comicBookFormats);

export type ComicBookFormat = typeof ComicBookFormat.Type;

const comicBookFormatMessages = {
	omnibus: catalogMessage("choice.omnibus"),
	"one-shot": catalogMessage("choice.one-shot"),
	hardcover: catalogMessage("choice.hardcover"),
	"single-issue": catalogMessage("choice.single-issue"),
	"graphic-novel": catalogMessage("choice.graphic-novel"),
	"annual-series": catalogMessage("choice.annual-series"),
	"limited-series": catalogMessage("choice.limited-series"),
	"trade-paperback": catalogMessage("choice.trade-paperback"),
	"digital-chapters": catalogMessage("choice.digital-chapters"),
} as const satisfies Record<ComicBookFormat, unknown>;

export const comicBookFormatMessage = (format: ComicBookFormat) => comicBookFormatMessages[format];
