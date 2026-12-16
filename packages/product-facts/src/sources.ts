export type DocsLink = { readonly name: string; readonly docsPath: string };

export type Integration = DocsLink & { readonly pro: boolean; readonly service: string };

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
	"YouTube Music",
	"Giant Bomb",
] as const;

export const importSources: readonly DocsLink[] = [
	{ name: "Trakt", docsPath: "/importing/trakt" },
	{ name: "Goodreads", docsPath: "/importing/goodreads" },
	{ name: "StoryGraph", docsPath: "/importing/storygraph" },
	{ name: "Hardcover", docsPath: "/importing/hardcover" },
	{ name: "MyAnimeList", docsPath: "/importing/myanimelist" },
	{ name: "AniList", docsPath: "/importing/anilist" },
	{ name: "IMDb", docsPath: "/importing/imdb" },
	{ name: "Netflix", docsPath: "/importing/netflix" },
	{ name: "Plex", docsPath: "/importing/plex" },
	{ name: "Jellyfin", docsPath: "/importing/jellyfin" },
	{ name: "Audiobookshelf", docsPath: "/importing/audiobookshelf" },
	{ name: "Spotify", docsPath: "/importing/spotify" },
	{ name: "IGDB", docsPath: "/importing/igdb" },
	{ name: "Grouvee", docsPath: "/importing/grouvee" },
	{ name: "MediaTracker", docsPath: "/importing/mediatracker" },
	{ name: "Movary", docsPath: "/importing/movary" },
	{ name: "Watcharr", docsPath: "/importing/watcharr" },
	{ name: "Hevy", docsPath: "/importing/hevy" },
	{ name: "Strong", docsPath: "/importing/strong-app" },
	{ name: "OpenScale", docsPath: "/importing/open-scale" },
];

export const integrations: readonly Integration[] = [
	{
		pro: false,
		service: "Jellyfin",
		name: "Jellyfin playback",
		docsPath: "/integrations/jellyfin-playback",
	},
	{
		pro: false,
		service: "Jellyfin",
		name: "Jellyfin library",
		docsPath: "/integrations/jellyfin-library",
	},
	{
		pro: true,
		service: "Jellyfin",
		name: "Jellyfin watched status",
		docsPath: "/integrations/jellyfin-watched-status",
	},
	{ pro: false, service: "Plex", name: "Plex playback", docsPath: "/integrations/plex-playback" },
	{ pro: false, service: "Plex", name: "Plex library", docsPath: "/integrations/plex-library" },
	{ pro: false, service: "Emby", name: "Emby playback", docsPath: "/integrations/emby-playback" },
	{ pro: false, service: "Emby", name: "Emby library", docsPath: "/integrations/emby-library" },
	{ pro: false, name: "Kodi", service: "Kodi", docsPath: "/integrations/kodi" },
	{
		pro: false,
		name: "Audiobookshelf",
		service: "Audiobookshelf",
		docsPath: "/integrations/audiobookshelf",
	},
	{ pro: false, name: "Komga", service: "Komga", docsPath: "/integrations/komga" },
	{ pro: false, name: "Radarr", service: "Radarr", docsPath: "/integrations/radarr" },
	{ pro: false, name: "Sonarr", service: "Sonarr", docsPath: "/integrations/sonarr" },
	{ pro: true, name: "AniList", service: "AniList", docsPath: "/integrations/anilist" },
	{ pro: true, name: "Spotify", service: "Spotify", docsPath: "/integrations/spotify" },
	{
		pro: true,
		name: "YouTube Music",
		service: "YouTube Music",
		docsPath: "/integrations/youtube-music",
	},
	{
		pro: true,
		name: "Ryot browser extension",
		service: "Ryot browser extension",
		docsPath: "/integrations/ryot-browser-extension",
	},
];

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
