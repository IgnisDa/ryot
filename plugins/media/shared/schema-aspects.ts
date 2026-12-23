import type { MediaArtworkSchemaSlug } from "./media-schema-slugs";

export type MediaArtworkAspect = "wide" | "square" | "portrait";

export const mediaSchemaAspects: Record<MediaArtworkSchemaSlug, MediaArtworkAspect> = {
	video: "wide",
	music: "square",
	person: "square",
	book: "portrait",
	show: "portrait",
	company: "square",
	manga: "portrait",
	movie: "portrait",
	anime: "portrait",
	podcast: "square",
	audiobook: "square",
	"music-group": "square",
	"book-group": "portrait",
	"comic-book": "portrait",
	"video-game": "portrait",
	"movie-group": "portrait",
	"visual-novel": "portrait",
	"audiobook-group": "square",
	"comic-book-group": "portrait",
	"video-game-group": "portrait",
};

const isMediaArtworkSchemaSlug = (slug: string): slug is MediaArtworkSchemaSlug =>
	Object.hasOwn(mediaSchemaAspects, slug);

export const mediaAspectOf = (slug: string): MediaArtworkAspect =>
	isMediaArtworkSchemaSlug(slug) ? mediaSchemaAspects[slug] : "portrait";
