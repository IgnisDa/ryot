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

/** Yank and sink integration providers, each run by the media integration workflow with its adapter. */
export const mediaSourceIntegrationProviders = (
	[
		{
			lot: "yank",
			slug: "jellyfin_inventory",
			adapter: "integration.jellyfin-inventory",
			name: catalogMessage("ownership.jellyfin-inventory"),
			description: catalogMessage("ownership.jellyfin-inventory-description"),
			settingsSchema: providerSettings("jellyfin_inventory", mediaServerInventoryFields),
		},
		{
			lot: "yank",
			slug: "emby_inventory",
			adapter: "integration.emby-inventory",
			name: catalogMessage("ownership.emby-inventory"),
			description: catalogMessage("ownership.emby-inventory-description"),
			settingsSchema: providerSettings("emby_inventory", mediaServerInventoryFields),
		},
		{
			lot: "sink",
			slug: "plex_sink",
			adapter: "integration.plex-sink",
			name: catalogMessage("integration-provider.plex-sink.name"),
			description: catalogMessage("integration-provider.plex-sink.description"),
			settingsSchema: providerSettings("plex_sink", {
				username: {
					...stringSetting(
						catalogMessage("property.username"),
						"Only process playback for this Plex user",
						false,
					),
					hint: catalogMessage("property.plex-username-hint"),
				},
			}),
		},
		{
			lot: "sink",
			slug: "jellyfin_sink",
			adapter: "integration.jellyfin-sink",
			name: catalogMessage("integration-provider.jellyfin-sink.name"),
			description: catalogMessage("integration-provider.jellyfin-sink.description"),
			settingsSchema: providerSettings("jellyfin_sink", {
				username: {
					...stringSetting(
						catalogMessage("property.username"),
						"Only process playback for this Jellyfin user",
						false,
					),
					hint: catalogMessage("property.jellyfin-username-hint"),
				},
				metadataProvider: {
					type: "enum",
					defaultValue: "tmdb",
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
			adapter: "integration.emby",
			settingsSchema: providerSettings("emby"),
			name: catalogMessage("integration-provider.emby.name"),
			description: catalogMessage("integration-provider.emby.description"),
		},
		{
			lot: "sink",
			slug: "kodi",
			adapter: "integration.kodi",
			settingsSchema: providerSettings("kodi"),
			name: catalogMessage("integration-provider.kodi.name"),
			description: catalogMessage("integration-provider.kodi.description"),
		},
		{
			lot: "sink",
			entitlement: "pro",
			slug: "ryot_browser_extension",
			adapter: "integration.browser-extension",
			name: catalogMessage("integration-provider.ryot-browser-extension.name"),
			description: catalogMessage("integration-provider.ryot-browser-extension.description"),
			settingsSchema: providerSettings("ryot_browser_extension", {
				disabledSites: {
					type: "array",
					label: catalogMessage("property.disabled-sites"),
					hint: catalogMessage("property.disabled-sites-hint"),
					description: "Sites ignored by the browser extension",
					items: stringSetting(catalogMessage("property.site"), "Hostname to ignore", false),
				},
			}),
		},
		{
			lot: "yank",
			slug: "anilist",
			entitlement: "pro",
			adapter: "integration.anilist",
			name: catalogMessage("provider.anilist.name"),
			description: catalogMessage("integration-provider.anilist.description"),
			settingsSchema: providerSettings("anilist", {
				syncAnime: {
					type: "boolean",
					defaultValue: true,
					label: catalogMessage("property.sync-anime"),
					hint: catalogMessage("property.sync-anime-hint"),
					description: "Read anime list state from AniList",
				},
				syncManga: {
					type: "boolean",
					defaultValue: true,
					label: catalogMessage("property.sync-manga"),
					hint: catalogMessage("property.sync-manga-hint"),
					description: "Read manga list state from AniList",
				},
				account: {
					type: "string",
					validation: { required: true },
					label: catalogMessage("property.anilist-account"),
					hint: catalogMessage("property.anilist-account-hint"),
					format: { provider: "anilist", kind: "oauth-connection" },
					description: "AniList account to read anime and manga list state from",
				},
			}),
		},
		{
			lot: "yank",
			slug: "komga",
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
			entitlement: "pro",
			slug: "youtube_music",
			adapter: "integration.youtube-music",
			name: catalogMessage("provider.youtube-music.name"),
			description: catalogMessage("integration-provider.youtube-music.description"),
			settingsSchema: providerSettings("youtube_music", {
				authCookie: stringSetting(
					catalogMessage("property.authentication-cookie"),
					"YouTube Music authentication cookie",
					true,
					true,
				),
				timezone: {
					...stringSetting(
						catalogMessage("property.timezone"),
						"Timezone used for daily history synchronization",
					),
					position: 0,
					format: { kind: "timezone" as const },
				},
			}),
		},
		{
			lot: "yank",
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
					hint: catalogMessage("property.spotify-account-hint"),
					format: { provider: "spotify", kind: "oauth-connection" },
					description: "Spotify account to read listening history from",
				},
			}),
		},
	] as const
).map(({ adapter, ...provider }) =>
	Object.assign({}, provider, {
		plan: { selections: { "integration-adapter": { value: adapter } } },
	}),
);
