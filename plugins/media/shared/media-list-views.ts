/** The saved view that lists each kind of title. */
export const mediaListViewSlugs = {
	book: "all-books",
	show: "all-shows",
	anime: "all-anime",
	manga: "all-manga",
	music: "all-music",
	movie: "all-movies",
	video: "all-videos",
	person: "all-people",
	podcast: "all-podcasts",
	company: "all-companies",
	audiobook: "all-audiobooks",
	"book-group": "all-book-series",
	"comic-book": "all-comic-books",
	"video-game": "all-video-games",
	"movie-group": "all-movie-series",
	"music-group": "all-music-albums",
	"visual-novel": "all-visual-novels",
	"audiobook-group": "all-audiobook-series",
	"comic-book-group": "all-comic-book-series",
	"video-game-group": "all-video-game-franchises",
} as const;

/** The list a title is found in; a season or episode has none of its own. */
export const mediaListViewSlug = (entitySchemaSlug: string) =>
	new Map<string, string>(Object.entries(mediaListViewSlugs)).get(entitySchemaSlug);
