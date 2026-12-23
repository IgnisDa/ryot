import publicCatalog from "./public-catalog.json";

export type DocsLink = { readonly name: string; readonly docsPath: string };

export const mediaSearchSources = [
	"TMDB",
	"TVDB",
	"IGDB",
	"AniList",
	"MyAnimeList",
	"Open Library",
	"Hardcover",
	"Audible",
	"Google Books",
	"iTunes",
	"Listen Notes",
	"MangaUpdates",
	"Metron",
	"MusicBrainz",
	"Spotify",
	"VNDB",
	"YouTube",
	"YouTube Music",
	"Giant Bomb",
] as const;

export const documentedImports = publicCatalog.importSources;
export const importSources = documentedImports.filter(({ website }) => website);
export const integrations = publicCatalog.integrations;

export const notificationChannels = [
	"Discord",
	"Telegram",
	"ntfy",
	"Gotify",
	"Pushover",
	"Pushbullet",
	"Pushsafer",
	"Apprise",
	"email",
] as const;
