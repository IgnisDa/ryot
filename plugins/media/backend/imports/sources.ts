import { timezoneUploadInputSchema, uploadInputSchema } from "@ryot-io/plugin-kit/import-inputs";

import { catalogMessage } from "../../shared/messages.generated";

const importDocs = (page: string) => ({ docsUrl: `https://docs.ryot.io/importing/${page}.html` });

const timezoneText = {
	label: catalogMessage("property.timezone"),
	hint: catalogMessage("property.timezone-hint"),
};

const apiKeyInputSchema = (name: string, apiKeyDescription = `${name} API token`) => ({
	unknownKeys: "strict" as const,
	fields: {
		apiKey: {
			position: 1,
			secret: true as const,
			type: "string" as const,
			description: apiKeyDescription,
			label: catalogMessage("property.api-key"),
			validation: { minLength: 1, required: true as const },
		},
		apiUrl: {
			position: 0,
			type: "string" as const,
			description: `${name} server URL`,
			format: { kind: "server-url" as const },
			validation: { required: true as const },
			label: catalogMessage("property.server-url"),
		},
		allowInsecureConnections: {
			position: 2,
			type: "boolean" as const,
			label: catalogMessage("property.allow-insecure-connections"),
			description: "Allow connections with invalid TLS certificates",
			hint: catalogMessage("property.allow-insecure-connections-hint"),
		},
	},
});

/**
 * The import sources the media import workflow runs, each selecting its parser. A source names the
 * providers that every title in it comes from, and none when its titles come from different ones.
 */
export const mediaImportSources = (
	[
		{
			slug: "spotify",
			providers: ["music.spotify"],
			exportHelp: importDocs("spotify"),
			name: catalogMessage("provider.spotify.name"),
			description: catalogMessage("import-source.spotify.description"),
			inputSchema: uploadInputSchema({
				allowedFileExtensions: ["zip"],
				label: catalogMessage("property.spotify-export"),
				hint: catalogMessage("property.spotify-export-hint"),
				description: "Spotify extended streaming history ZIP",
			}),
		},
		{
			slug: "youtube",
			providers: ["video.youtube"],
			exportHelp: importDocs("youtube"),
			name: catalogMessage("provider.youtube.name"),
			description: catalogMessage("import-source.youtube.description"),
			inputSchema: {
				unknownKeys: "strict",
				fields: {
					...timezoneUploadInputSchema(
						{
							allowedFileExtensions: ["zip"],
							label: catalogMessage("property.youtube-export"),
							description: "Google Takeout ZIP with YouTube data",
							hint: catalogMessage("property.youtube-export-hint"),
						},
						{
							label: catalogMessage("property.timezone"),
							hint: catalogMessage("property.youtube-timezone-hint"),
						},
					).fields,
					countShorts: {
						position: 4,
						type: "boolean",
						defaultValue: false,
						validation: { required: true },
						label: catalogMessage("property.count-shorts"),
						hint: catalogMessage("property.import-shorts-hint"),
						description: "Count the YouTube Shorts watched each day",
					},
					importMusic: {
						position: 2,
						type: "boolean",
						defaultValue: true,
						validation: { required: true },
						label: catalogMessage("property.import-music"),
						hint: catalogMessage("property.import-music-hint"),
						description: "Import songs from YouTube Music history and playlists",
					},
					monitorChannels: {
						position: 3,
						type: "boolean",
						defaultValue: false,
						validation: { required: true },
						label: catalogMessage("property.monitor-channels"),
						hint: catalogMessage("property.monitor-channels-hint"),
						description: "Monitor subscribed channels for new videos",
					},
				},
			},
		},
		{
			slug: "netflix",
			exportHelp: importDocs("netflix"),
			providers: ["movie.tmdb", "show.tmdb"],
			name: catalogMessage("import-source.netflix.name"),
			description: catalogMessage("import-source.netflix.description"),
			inputSchema: {
				unknownKeys: "strict",
				fields: {
					...uploadInputSchema({
						allowedFileExtensions: ["zip"],
						description: "Netflix data export ZIP",
						label: catalogMessage("property.netflix-export"),
						hint: catalogMessage("property.netflix-export-hint"),
					}).fields,
					profileName: {
						position: 1,
						type: "string",
						label: catalogMessage("property.profile-name"),
						hint: catalogMessage("property.profile-name-hint"),
						description: "Only import viewing activity for this Netflix profile",
					},
				},
			},
		},
		{
			providers: [],
			slug: "goodreads",
			exportHelp: importDocs("goodreads"),
			name: catalogMessage("import-source.goodreads.name"),
			description: catalogMessage("import-source.goodreads.description"),
			inputSchema: uploadInputSchema({
				allowedFileExtensions: ["csv"],
				description: "Goodreads library export CSV",
				label: catalogMessage("property.goodreads-export"),
				hint: catalogMessage("property.goodreads-export-hint"),
			}),
		},
		{
			providers: [],
			slug: "storygraph",
			exportHelp: importDocs("storygraph"),
			name: catalogMessage("import-source.storygraph.name"),
			description: catalogMessage("import-source.storygraph.description"),
			inputSchema: uploadInputSchema({
				allowedFileExtensions: ["csv"],
				description: "StoryGraph library export CSV",
				label: catalogMessage("property.storygraph-export"),
				hint: catalogMessage("property.storygraph-export-hint"),
			}),
		},
		{
			slug: "hardcover",
			providers: ["book.hardcover"],
			exportHelp: importDocs("hardcover"),
			name: catalogMessage("provider.hardcover.name"),
			description: catalogMessage("import-source.hardcover.description"),
			inputSchema: uploadInputSchema({
				allowedFileExtensions: ["csv"],
				description: "Hardcover library export CSV",
				label: catalogMessage("property.hardcover-export"),
				hint: catalogMessage("property.hardcover-export-hint"),
			}),
		},
		{
			slug: "anilist",
			exportHelp: importDocs("anilist"),
			providers: ["anime.anilist", "manga.anilist"],
			name: catalogMessage("provider.anilist.name"),
			description: catalogMessage("import-source.anilist.description"),
			inputSchema: timezoneUploadInputSchema(
				{
					allowedFileExtensions: ["json"],
					description: "AniList JSON export",
					label: catalogMessage("property.anilist-export"),
					hint: catalogMessage("property.anilist-export-hint"),
				},
				timezoneText,
			),
		},
		{
			slug: "trakt",
			exportHelp: importDocs("trakt"),
			providers: ["movie.tmdb", "show.tmdb"],
			name: catalogMessage("import-source.trakt.name"),
			description: catalogMessage("import-source.trakt.description"),
			inputSchema: {
				unknownKeys: "strict",
				rules: [
					{
						kind: "visibility",
						path: ["exportUploadToken"],
						visibility: { hidden: true },
						when: { path: ["mode"], value: "export", operator: "neq" },
					},
					{
						path: ["username"],
						kind: "visibility",
						visibility: { hidden: true },
						when: { value: "user", path: ["mode"], operator: "neq" },
					},
					{
						path: ["url"],
						kind: "visibility",
						visibility: { hidden: true },
						when: { value: "list", path: ["mode"], operator: "neq" },
					},
					{
						kind: "visibility",
						path: ["collection"],
						visibility: { hidden: true },
						when: { value: "list", path: ["mode"], operator: "neq" },
					},
				],
				fields: {
					username: {
						position: 2,
						type: "string",
						description: "Public Trakt profile slug",
						label: catalogMessage("property.username"),
						validation: { minLength: 1, required: true },
						hint: catalogMessage("property.username-hint"),
					},
					url: {
						position: 3,
						type: "string",
						format: { kind: "url" },
						validation: { required: true },
						description: "Public Trakt list URL",
						label: catalogMessage("property.list-url"),
						hint: catalogMessage("property.list-url-hint"),
					},
					collection: {
						position: 4,
						type: "string",
						label: catalogMessage("property.collection"),
						validation: { minLength: 1, required: true },
						hint: catalogMessage("property.collection-hint"),
						description: "Ryot collection for imported list items",
					},
					exportUploadToken: {
						position: 1,
						type: "string",
						description: "Trakt data export ZIP",
						validation: { minLength: 1, required: true },
						label: catalogMessage("property.export-file"),
						hint: catalogMessage("property.export-file-hint"),
						format: { kind: "upload", allowedFileExtensions: ["zip"] },
					},
					mode: {
						position: 0,
						type: "enum",
						validation: { required: true },
						description: "How to import Trakt data",
						label: catalogMessage("property.import-method"),
						choices: {
							kind: "static",
							values: [
								{ value: "export", label: catalogMessage("property.export-file") },
								{ value: "user", label: catalogMessage("property.username") },
								{ value: "list", label: catalogMessage("choice.list") },
							],
						},
					},
				},
			},
		},
		{
			slug: "imdb",
			exportHelp: importDocs("imdb"),
			providers: ["movie.tmdb", "show.tmdb"],
			name: catalogMessage("import-source.imdb.name"),
			description: catalogMessage("import-source.imdb.description"),
			inputSchema: uploadInputSchema({
				allowedFileExtensions: ["csv"],
				label: catalogMessage("property.imdb-export"),
				hint: catalogMessage("property.imdb-export-hint"),
				description: "IMDb watchlist or ratings export CSV",
			}),
		},
		{
			slug: "igdb",
			providers: ["video-game.igdb"],
			exportHelp: importDocs("igdb"),
			name: catalogMessage("provider.igdb.name"),
			description: catalogMessage("import-source.igdb.description"),
			inputSchema: {
				unknownKeys: "strict",
				fields: {
					...uploadInputSchema({
						allowedFileExtensions: ["csv"],
						description: "IGDB game export CSV",
						label: catalogMessage("property.igdb-export"),
						hint: catalogMessage("property.igdb-export-hint"),
					}).fields,
					collection: {
						position: 1,
						type: "string",
						label: catalogMessage("property.collection"),
						validation: { minLength: 1, required: true },
						description: "Ryot collection for imported games",
						hint: catalogMessage("property.collection-hint-2"),
					},
				},
			},
		},
		{
			slug: "grouvee",
			exportHelp: importDocs("grouvee"),
			providers: ["video-game.giant-bomb"],
			name: catalogMessage("import-source.grouvee.name"),
			description: catalogMessage("import-source.grouvee.description"),
			inputSchema: uploadInputSchema({
				allowedFileExtensions: ["csv"],
				description: "Grouvee game export CSV",
				label: catalogMessage("property.grouvee-export"),
				hint: catalogMessage("property.grouvee-export-hint"),
			}),
		},
		{
			slug: "watcharr",
			exportHelp: importDocs("watcharr"),
			providers: ["movie.tmdb", "show.tmdb"],
			name: catalogMessage("import-source.watcharr.name"),
			description: catalogMessage("import-source.watcharr.description"),
			inputSchema: uploadInputSchema({
				allowedFileExtensions: ["json"],
				description: "Watcharr JSON export",
				label: catalogMessage("property.watcharr-export"),
				hint: catalogMessage("property.watcharr-export-hint"),
			}),
		},
		{
			providers: [],
			slug: "media-history",
			exportHelp: importDocs("media-history"),
			name: catalogMessage("import-source.media-history.name"),
			description: catalogMessage("import-source.media-history.description"),
			inputSchema: uploadInputSchema({
				allowedFileExtensions: ["json"],
				description: "Media history JSON document",
				label: catalogMessage("property.media-history-file"),
				hint: catalogMessage("property.media-history-file-hint"),
			}),
		},
		{
			slug: "movary",
			providers: ["movie.tmdb"],
			exportHelp: importDocs("movary"),
			name: catalogMessage("import-source.movary.name"),
			description: catalogMessage("import-source.movary.description"),
			inputSchema: {
				unknownKeys: "strict",
				fields: {
					historyUploadToken: {
						position: 0,
						type: "string",
						description: "Movary history.csv export",
						validation: { minLength: 1, required: true },
						label: catalogMessage("property.history-export"),
						hint: catalogMessage("property.history-export-hint"),
						format: { kind: "upload", allowedFileExtensions: ["csv"] },
					},
					ratingsUploadToken: {
						position: 1,
						type: "string",
						description: "Movary ratings.csv export",
						validation: { minLength: 1, required: true },
						label: catalogMessage("property.ratings-export"),
						hint: catalogMessage("property.ratings-export-hint"),
						format: { kind: "upload", allowedFileExtensions: ["csv"] },
					},
					watchlistUploadToken: {
						position: 2,
						type: "string",
						description: "Movary watchlist.csv export",
						validation: { minLength: 1, required: true },
						label: catalogMessage("property.watchlist-export"),
						hint: catalogMessage("property.watchlist-export-hint"),
						format: { kind: "upload", allowedFileExtensions: ["csv"] },
					},
				},
			},
		},
		{
			slug: "myanimelist",
			exportHelp: importDocs("myanimelist"),
			name: catalogMessage("provider.myanimelist.name"),
			providers: ["anime.myanimelist", "manga.myanimelist"],
			description: catalogMessage("import-source.myanimelist.description"),
			inputSchema: {
				unknownKeys: "strict",
				rules: [
					{
						kind: "validation",
						path: ["animeUploadToken"],
						validation: { required: true },
						when: { operator: "not_exists", path: ["mangaUploadToken"] },
					},
					{
						kind: "validation",
						path: ["mangaUploadToken"],
						validation: { required: true },
						when: { operator: "not_exists", path: ["animeUploadToken"] },
					},
				],
				fields: {
					animeUploadToken: {
						position: 0,
						type: "string",
						validation: { minLength: 1 },
						description: "MyAnimeList anime export",
						label: catalogMessage("property.anime-export"),
						format: { kind: "upload", allowedFileExtensions: ["gz", "xml"] },
					},
					mangaUploadToken: {
						position: 1,
						type: "string",
						validation: { minLength: 1 },
						description: "MyAnimeList manga export",
						label: catalogMessage("property.manga-export"),
						format: { kind: "upload", allowedFileExtensions: ["gz", "xml"] },
					},
				},
			},
		},
		{
			slug: "jellyfin",
			exportHelp: importDocs("jellyfin"),
			providers: ["movie.tmdb", "show.tmdb"],
			name: catalogMessage("import-source.jellyfin.name"),
			description: catalogMessage("import-source.jellyfin.description"),
			inputSchema: {
				unknownKeys: "strict",
				fields: {
					username: {
						position: 1,
						type: "string",
						description: "Jellyfin username",
						label: catalogMessage("property.username"),
						validation: { minLength: 1, required: true },
					},
					password: {
						position: 2,
						secret: true,
						type: "string",
						validation: { minLength: 1 },
						description: "Jellyfin password",
						label: catalogMessage("property.password"),
					},
					apiUrl: {
						position: 0,
						type: "string",
						format: { kind: "server-url" },
						validation: { required: true },
						description: "Jellyfin server URL",
						label: catalogMessage("property.server-url"),
					},
					allowInsecureConnections: {
						position: 3,
						type: "boolean",
						label: catalogMessage("property.allow-insecure-connections"),
						description: "Allow connections with invalid TLS certificates",
						hint: catalogMessage("property.allow-insecure-connections-hint"),
					},
				},
			},
		},
		{
			slug: "plex",
			exportHelp: importDocs("plex"),
			providers: ["movie.tmdb", "show.tmdb"],
			name: catalogMessage("import-source.plex.name"),
			description: catalogMessage("import-source.plex.description"),
			inputSchema: apiKeyInputSchema("Plex", "Plex authentication token"),
		},
		{
			providers: [],
			slug: "audiobookshelf",
			exportHelp: importDocs("audiobookshelf"),
			inputSchema: apiKeyInputSchema("Audiobookshelf"),
			name: catalogMessage("import-source.audiobookshelf.name"),
			description: catalogMessage("import-source.audiobookshelf.description"),
		},
		{
			providers: [],
			slug: "media_tracker",
			exportHelp: importDocs("mediatracker"),
			inputSchema: apiKeyInputSchema("MediaTracker"),
			name: catalogMessage("import-source.media-tracker.name"),
			description: catalogMessage("import-source.media-tracker.description"),
		},
	] as const
).map(({ providers, ...source }) =>
	Object.assign(source, {
		plan: {
			providers,
			selections: {
				"source-parser":
					source.slug === "trakt"
						? { field: "mode", cases: { user: "trakt", list: "trakt", export: "trakt-export" } }
						: { value: source.slug },
			},
		},
	}),
);
