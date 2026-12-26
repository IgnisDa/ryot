import { catalogMessage } from "../../shared/messages.generated";
import { providerSettings, serverUrlSetting, stringSetting } from "./provider-settings";

const syncCopiesSetting = {
	type: "boolean",
	defaultValue: false,
	label: catalogMessage("ownership.integration-setting"),
	description: "Synchronize individually addressable copies from the source library",
} as const;

const mediaServerInventoryFields = {
	baseUrl: serverUrlSetting(catalogMessage("property.base-url"), "Media server URL"),
	userId: stringSetting(catalogMessage("ownership.server-user-id"), "Media server user ID"),
	apiKey: stringSetting(catalogMessage("property.api-key"), "Media server API key", true, true),
};

const tmdb = ["movie.tmdb", "show.tmdb"];

/**
 * Yank, sink and browser integration providers, each run by the media integration workflow with its
 * adapter. One names the providers that every title it reads comes from, unless its adapter or its
 * connection already needs their configuration.
 */
export const mediaSourceIntegrationProviders = (
	[
		{
			lot: "yank",
			providers: tmdb,
			slug: "jellyfin_inventory",
			adapter: "integration.jellyfin-inventory",
			name: catalogMessage("ownership.jellyfin-inventory"),
			description: catalogMessage("ownership.jellyfin-inventory-description"),
			settingsSchema: providerSettings("jellyfin_inventory", mediaServerInventoryFields),
		},
		{
			lot: "yank",
			providers: tmdb,
			slug: "emby_inventory",
			adapter: "integration.emby-inventory",
			name: catalogMessage("ownership.emby-inventory"),
			description: catalogMessage("ownership.emby-inventory-description"),
			settingsSchema: providerSettings("emby_inventory", mediaServerInventoryFields),
		},
		{
			lot: "sink",
			providers: tmdb,
			slug: "plex_sink",
			adapter: "integration.plex-sink",
			name: catalogMessage("integration-provider.plex-sink.name"),
			description: catalogMessage("integration-provider.plex-sink.description"),
			settingsSchema: providerSettings("plex_sink", {
				username: {
					...stringSetting(
						catalogMessage("property.username"),
						"Only record what this Plex user plays",
						false,
					),
					hint: catalogMessage("property.plex-username-hint"),
				},
			}),
		},
		{
			lot: "sink",
			providers: [],
			slug: "jellyfin_sink",
			name: catalogMessage("integration-provider.jellyfin-sink.name"),
			description: catalogMessage("integration-provider.jellyfin-sink.description"),
			adapter: {
				field: "metadataProvider",
				cases: { tmdb: "integration.jellyfin-sink-tmdb", tvdb: "integration.jellyfin-sink-tvdb" },
			},
			settingsSchema: providerSettings("jellyfin_sink", {
				username: {
					...stringSetting(
						catalogMessage("property.username"),
						"Only record what this Jellyfin user plays",
						false,
					),
					hint: catalogMessage("property.jellyfin-username-hint"),
				},
				metadataProvider: {
					type: "enum",
					defaultValue: "tmdb",
					validation: { required: true },
					label: catalogMessage("property.metadata-provider"),
					hint: catalogMessage("property.metadata-provider-hint"),
					description: "Provider used to identify Jellyfin media",
					choices: { kind: "static", values: [{ value: "tmdb" }, { value: "tvdb" }] },
				},
			}),
		},
		{
			lot: "sink",
			slug: "emby",
			providers: tmdb,
			adapter: "integration.emby",
			settingsSchema: providerSettings("emby"),
			name: catalogMessage("integration-provider.emby.name"),
			description: catalogMessage("integration-provider.emby.description"),
		},
		{
			lot: "sink",
			slug: "kodi",
			providers: tmdb,
			adapter: "integration.kodi",
			settingsSchema: providerSettings("kodi"),
			name: catalogMessage("integration-provider.kodi.name"),
			description: catalogMessage("integration-provider.kodi.description"),
		},
		{
			url: "host",
			lot: "browser",
			providers: tmdb,
			slug: "streaming_websites",
			settingsSchema: { fields: {} },
			recognize: "recognize-streaming-page",
			adapter: "integration.streaming-websites",
			page: ["title", "headings", "structured-data"],
			observe: { kind: "playback", minimumSeconds: 600 },
			name: catalogMessage("integration-provider.streaming-websites.name"),
			description: catalogMessage("integration-provider.streaming-websites.description"),
		},
		{
			lot: "yank",
			slug: "anilist",
			entitlement: "pro",
			adapter: "integration.anilist",
			providers: ["anime.anilist", "manga.anilist"],
			name: catalogMessage("provider.anilist.name"),
			description: catalogMessage("integration-provider.anilist.description"),
			settingsSchema: providerSettings("anilist", {
				syncAnime: {
					type: "boolean",
					defaultValue: true,
					label: catalogMessage("property.sync-anime"),
					description: "Read anime list state from AniList",
				},
				syncManga: {
					type: "boolean",
					defaultValue: true,
					label: catalogMessage("property.sync-manga"),
					description: "Read manga list state from AniList",
				},
				account: {
					type: "string",
					validation: { required: true },
					label: catalogMessage("property.anilist-account"),
					format: { provider: "anilist", kind: "oauth-connection" },
					description: "AniList account to read anime and manga list state from",
				},
			}),
		},
		{
			lot: "yank",
			slug: "komga",
			providers: [],
			adapter: "integration.komga",
			name: catalogMessage("integration-provider.komga.name"),
			description: catalogMessage("integration-provider.komga.description"),
			settingsSchema: providerSettings("komga", {
				syncCopies: syncCopiesSetting,
				baseUrl: serverUrlSetting(catalogMessage("property.base-url"), "Komga instance URL"),
				apiKey: stringSetting(catalogMessage("property.api-key"), "Komga API key", true, true),
			}),
		},
		{
			lot: "yank",
			providers: tmdb,
			slug: "plex_yank",
			adapter: "integration.plex-yank",
			name: catalogMessage("integration-provider.plex-yank.name"),
			description: catalogMessage("integration-provider.plex-yank.description"),
			settingsSchema: providerSettings("plex_yank", {
				syncCopies: syncCopiesSetting,
				baseUrl: serverUrlSetting(catalogMessage("property.base-url"), "Plex instance URL"),
				token: stringSetting(catalogMessage("property.token"), "Plex access token", true, true),
			}),
		},
		{
			lot: "yank",
			providers: [],
			slug: "audiobookshelf",
			adapter: "integration.audiobookshelf",
			name: catalogMessage("import-source.audiobookshelf.name"),
			description: catalogMessage("integration-provider.audiobookshelf.description"),
			settingsSchema: providerSettings("audiobookshelf", {
				syncCopies: syncCopiesSetting,
				baseUrl: serverUrlSetting(
					catalogMessage("property.base-url"),
					"Audiobookshelf instance URL",
				),
				token: stringSetting(
					catalogMessage("property.token"),
					"Audiobookshelf access token",
					true,
					true,
				),
			}),
		},
		{
			lot: "yank",
			providers: [],
			slug: "youtube",
			entitlement: "pro",
			adapter: "integration.youtube",
			name: catalogMessage("provider.youtube.name"),
			description: catalogMessage("integration-provider.youtube.description"),
			settingsSchema: providerSettings("youtube", {
				authCookie: {
					...stringSetting(
						catalogMessage("property.authentication-cookie"),
						"YouTube authentication cookie",
						true,
						true,
					),
					position: 1,
				},
				timezone: {
					...stringSetting(
						catalogMessage("property.timezone"),
						"Timezone used for daily history synchronization",
					),
					position: 0,
					format: { kind: "timezone" as const },
				},
				syncVideos: {
					position: 2,
					type: "boolean",
					defaultValue: true,
					validation: { required: true },
					description: "Record watched YouTube videos",
					label: catalogMessage("property.sync-videos"),
				},
				syncMusic: {
					position: 3,
					type: "boolean",
					defaultValue: true,
					validation: { required: true },
					label: catalogMessage("property.sync-music"),
					description: "Record songs played in YouTube Music",
				},
				countShorts: {
					position: 4,
					type: "boolean",
					defaultValue: true,
					validation: { required: true },
					label: catalogMessage("property.count-shorts"),
					hint: catalogMessage("property.count-shorts-hint"),
					description: "Count the YouTube Shorts watched each day",
				},
			}),
		},
		{
			lot: "yank",
			providers: [],
			slug: "spotify",
			entitlement: "pro",
			adapter: "integration.spotify",
			name: catalogMessage("provider.spotify.name"),
			description: catalogMessage("integration-provider.spotify.description"),
			settingsSchema: providerSettings("spotify", {
				account: {
					type: "string",
					validation: { required: true },
					label: catalogMessage("property.spotify-account"),
					format: { provider: "spotify", kind: "oauth-connection" },
					description: "Spotify account to read listening history from",
				},
			}),
		},
	] as const
).map(({ adapter, providers, ...provider }) =>
	Object.assign({}, provider, {
		plan: {
			providers,
			selections: {
				"integration-adapter": typeof adapter === "string" ? { value: adapter } : adapter,
			},
		},
	}),
);
