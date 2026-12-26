import { definePluginConfig, integerField, stringField } from "@ryot-io/plugin-kit/config";
import type { AppNumberPropertyValidation } from "@ryot-io/plugin-kit/schema";

import { catalogMessage } from "../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";

const nonNegativeValidation: AppNumberPropertyValidation = { minimum: 0 };

const mediaConfigDefinition = definePluginConfig(PLUGIN_PACKAGE_ID, {
	anilistClientId: stringField({
		description: "Client ID for AniList accounts",
		label: catalogMessage("property.anilist-client-id"),
	}),
	metronUsername: stringField({
		label: catalogMessage("property.metron-username"),
		description: "Username used to access Metron metadata",
	}),
	traktClientId: stringField({
		label: catalogMessage("property.trakt-client-id"),
		description: "Client ID used to import data from Trakt",
	}),
	spotifyClientId: stringField({
		label: catalogMessage("property.spotify-client-id"),
		description: "Client ID for Spotify metadata & accounts",
	}),
	tvdbApiKey: stringField({
		secret: true,
		label: catalogMessage("property.tvdb-api-key"),
		description: "API key used to access TVDB metadata",
	}),
	malClientId: stringField({
		label: catalogMessage("property.myanimelist-client-id"),
		description: "Client ID used to access MyAnimeList metadata",
	}),
	metronPassword: stringField({
		secret: true,
		label: catalogMessage("property.metron-password"),
		description: "Password used to access Metron metadata",
	}),
	tmdbAccessToken: stringField({
		secret: true,
		label: catalogMessage("property.tmdb-access-token"),
		description: "Access token used to access TMDB metadata",
	}),
	hardcoverApiKey: stringField({
		secret: true,
		label: catalogMessage("property.hardcover-api-key"),
		description: "API key used to access Hardcover metadata",
	}),
	anilistClientSecret: stringField({
		secret: true,
		description: "Client secret for AniList accounts",
		label: catalogMessage("property.anilist-client-secret"),
	}),
	giantBombApiKey: stringField({
		secret: true,
		label: catalogMessage("property.giant-bomb-api-key"),
		description: "API key used to access Giant Bomb metadata",
	}),
	googleBooksApiKey: stringField({
		secret: true,
		label: catalogMessage("property.google-books-api-key"),
		description: "API key used to access Google Books metadata",
	}),
	listennotesApiKey: stringField({
		secret: true,
		label: catalogMessage("property.listen-notes-api-key"),
		description: "API key used to access Listen Notes metadata",
	}),
	spotifyClientSecret: stringField({
		secret: true,
		label: catalogMessage("property.spotify-client-secret"),
		description: "Client secret for Spotify metadata & accounts",
	}),
	twitchClientId: stringField({
		label: catalogMessage("property.twitch-client-id"),
		description: "Client ID used to access IGDB metadata",
		hint: catalogMessage("property.twitch-client-id-hint"),
	}),
	twitchClientSecret: stringField({
		secret: true,
		label: catalogMessage("property.twitch-client-secret"),
		description: "Client secret used to access IGDB metadata",
		hint: catalogMessage("property.twitch-client-secret-hint"),
	}),
	tmdbUrl: stringField({
		format: { kind: "server-url" },
		label: catalogMessage("property.tmdb-url"),
		hint: catalogMessage("property.tmdb-url-hint"),
		description: "Address used instead of api.themoviedb.org, such as a proxy's",
	}),
	progressUpdateThresholdHours: integerField({
		defaultValue: 2,
		validation: nonNegativeValidation,
		label: catalogMessage("property.progress-update-threshold"),
		hint: catalogMessage("property.progress-update-threshold-hint"),
		description: "Hours used to debounce repeated completion updates",
	}),
});

export const mediaConfigSchema = mediaConfigDefinition.schema;
