import { type MediaActivityLogger, mediaActivityLogger } from "./state";

export const mediaActivityLoggers = {
	book: mediaActivityLogger("book", { verb: "read", kind: "book" }),
	show: mediaActivityLogger("show", { kind: "show", verb: "watch" }),
	manga: mediaActivityLogger("manga", { verb: "read", kind: "manga" }),
	anime: mediaActivityLogger("anime", { verb: "watch", kind: "anime" }),
	movie: mediaActivityLogger("movie", { verb: "watch", kind: "movie" }),
	video: mediaActivityLogger("video", { verb: "watch", kind: "video" }),
	music: mediaActivityLogger("music", { kind: "music", verb: "listen" }),
	podcast: mediaActivityLogger("podcast", { verb: "listen", kind: "podcast" }),
	audiobook: mediaActivityLogger("audiobook", { verb: "listen", kind: "audiobook" }),
	"comic-book": mediaActivityLogger("comic-book", { verb: "read", kind: "comic_book" }),
	"video-game": mediaActivityLogger("video-game", { verb: "play", kind: "video_game" }),
	"visual-novel": mediaActivityLogger("visual-novel", { verb: "read", kind: "visual_novel" }),
} as const satisfies Record<string, MediaActivityLogger>;

const loggersBySlug = new Map<string, MediaActivityLogger>(Object.entries(mediaActivityLoggers));

/** How titles of `entitySchemaSlug` are logged, or `undefined` for what cannot be logged. */
export const mediaActivityLoggerOf = (entitySchemaSlug: string) =>
	loggersBySlug.get(entitySchemaSlug);
