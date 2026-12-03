import type { AutomationIntegrationProvider } from "@ryot-app/plugin-backend-sdk/automation";

import { catalogMessage } from "../../shared/messages.generated";

const stringSetting = (
	label: { readonly key: string },
	description: string,
	required = true,
	secret = false,
) => ({
	label,
	description,
	type: "string" as const,
	...(secret ? { secret: true as const } : {}),
	...(required ? { validation: { required: true as const } } : {}),
});

const kindSetting = (kind: string) => ({
	defaultValue: kind,
	type: "enum" as const,
	validation: { required: true as const },
	label: catalogMessage("property.provider-kind"),
	description: "Integration provider discriminator",
	hint: catalogMessage("property.provider-kind-hint"),
	choices: { kind: "static" as const, values: [{ value: kind }] },
});

const providerSettings = (kind: string, fields = {}) => ({
	fields: { kind: kindSetting(kind), ...fields },
});

const syncCopiesSetting = {
	type: "boolean",
	defaultValue: false,
	label: catalogMessage("ownership.integration-setting"),
	description: "Synchronize individually addressable copies from the source library",
} as const;

const mediaServerInventoryFields = {
	baseUrl: stringSetting(catalogMessage("property.base-url"), "Media server URL"),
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
				baseUrl: stringSetting(catalogMessage("property.base-url"), "Komga instance URL"),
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
				baseUrl: stringSetting(catalogMessage("property.base-url"), "Plex instance URL"),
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
				baseUrl: stringSetting(catalogMessage("property.base-url"), "Audiobookshelf instance URL"),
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

export const radarrIntegrationProvider = {
	slug: "radarr",
	name: catalogMessage("integration-provider.radarr.name"),
	description: catalogMessage("integration-provider.radarr.description"),
	settingsSchema: providerSettings("radarr", {
		baseUrl: stringSetting(catalogMessage("property.base-url"), "Radarr instance URL"),
		apiKey: stringSetting(catalogMessage("property.api-key"), "Radarr API key", true, true),
		profileId: stringSetting(catalogMessage("property.profile-id"), "Radarr quality profile ID"),
		rootFolderPath: stringSetting(
			catalogMessage("property.root-folder-path"),
			"Radarr root folder path",
		),
		syncCollectionIds: {
			type: "array",
			label: catalogMessage("property.collections"),
			hint: catalogMessage("property.collections-hint"),
			description: "Collection IDs synchronized to Radarr",
			items: stringSetting(catalogMessage("property.collection-id"), "Collection ID", false),
		},
		tagIds: {
			type: "array",
			description: "Radarr tag IDs",
			label: catalogMessage("property.tag-ids"),
			hint: catalogMessage("property.tag-ids-hint"),
			items: {
				type: "integer",
				description: "Radarr tag ID",
				label: catalogMessage("property.tag-id"),
				hint: catalogMessage("property.tag-id-hint"),
			},
		},
	}),
} satisfies AutomationIntegrationProvider;

export const sonarrIntegrationProvider = {
	slug: "sonarr",
	name: catalogMessage("integration-provider.sonarr.name"),
	description: catalogMessage("integration-provider.sonarr.description"),
	settingsSchema: providerSettings("sonarr", {
		baseUrl: stringSetting(catalogMessage("property.base-url"), "Sonarr instance URL"),
		apiKey: stringSetting(catalogMessage("property.api-key"), "Sonarr API key", true, true),
		profileId: stringSetting(catalogMessage("property.profile-id"), "Sonarr quality profile ID"),
		rootFolderPath: stringSetting(
			catalogMessage("property.root-folder-path"),
			"Sonarr root folder path",
		),
		syncCollectionIds: {
			type: "array",
			label: catalogMessage("property.collections"),
			hint: catalogMessage("property.collections-hint-2"),
			description: "Collection IDs synchronized to Sonarr",
			items: stringSetting(catalogMessage("property.collection-id"), "Collection ID", false),
		},
		tagIds: {
			type: "array",
			description: "Sonarr tag IDs",
			label: catalogMessage("property.tag-ids"),
			hint: catalogMessage("property.tag-ids-hint-2"),
			items: {
				type: "integer",
				description: "Sonarr tag ID",
				label: catalogMessage("property.tag-id"),
				hint: catalogMessage("property.tag-id-hint-2"),
			},
		},
	}),
} satisfies AutomationIntegrationProvider;

export const jellyfinPushIntegrationProvider = {
	entitlement: "pro",
	slug: "jellyfin_push",
	name: catalogMessage("integration-provider.jellyfin-push.name"),
	description: catalogMessage("integration-provider.jellyfin-push.description"),
	settingsSchema: providerSettings("jellyfin_push", {
		username: stringSetting(catalogMessage("property.username"), "Jellyfin username"),
		baseUrl: stringSetting(catalogMessage("property.base-url"), "Jellyfin instance URL"),
		password: stringSetting(catalogMessage("property.password"), "Jellyfin password", false, true),
	}),
} satisfies AutomationIntegrationProvider;
