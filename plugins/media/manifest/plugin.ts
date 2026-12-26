import {
	type AuthoredEntitySchemaBrowse,
	definePlugin,
	type ManifestText,
	type PluginEntityEditor,
	publishingFields,
} from "@ryot-io/plugin-kit/manifest";

import { mediaEntityPresentationSource } from "../shared/entity-presentations";
import {
	isMediaChildEntitySchemaSlug,
	mediaEntityCreateRoute,
	mediaEntityEditorRoutes,
} from "../shared/media-entity-editors";
import {
	builtinMediaEntitySchemaSlugs,
	mediaGroupSlugs,
	mediaLibraryMemberEntitySchemaSlugs,
	mediaLibraryMembership,
	mediaTitleLibraryMembership,
} from "../shared/media-schema-slugs";
import { catalogMessage } from "../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";
import { mediaPresentationProjection } from "../shared/presentation-sources";
import { consumedOnSettingKeys, platformSettingKeys } from "../shared/remembered-lists";
import {
	DEFAULT_UPCOMING_DAYS_AHEAD,
	MAX_UPCOMING_DAYS_AHEAD,
	UPCOMING_DAYS_AHEAD_SETTING,
	UPCOMING_ONE_PER_TITLE_SETTING,
} from "../shared/upcoming-settings";
import { mediaBrowse } from "./browse";
import { mediaCalendarSources } from "./calendar-sources";
import { mediaConfigSchema } from "./config";
import { mediaEntityEditor } from "./entity-editors";
import { mediaDeclaredQueries } from "./queries";
import { mediaSavedViews, mediaTrackers } from "./saved-views";
import {
	hasConsumptionProjection,
	mediaConsumptionProjection,
} from "./schemas/consumption-projection";
import { mediaEntitySchemas } from "./schemas/entity";
import { builtinRelationshipSchemas } from "./schemas/relationship";
import { mediaSignalSchemas } from "./schemas/signal";
import { mediaSignalSchedules } from "./signal-schedules";
import { mediaStartingPoints } from "./starting-points";
import { mediaUserStatePolicy } from "./user-state";
import { watchProviderUserSettingFields } from "./watch-provider-settings";

const entitySchemas = mediaEntitySchemas().map(
	(
		schema,
	): ReturnType<typeof mediaEntitySchemas>[number] & {
		readonly editor?: PluginEntityEditor;
		readonly browse?: AuthoredEntitySchemaBrowse;
	} => {
		const editor = mediaEntityEditor(schema);
		const browse = mediaBrowse(schema);
		const browsed = Object.assign(
			{},
			schema,
			browse ? { browse } : {},
			mediaLibraryMemberEntitySchemaSlugs.some((slug) => slug === schema.slug) &&
				!isMediaChildEntitySchemaSlug(schema.slug)
				? {
						library: schema.eventSchemas.some((event) => event.slug === "backlog")
							? mediaTitleLibraryMembership(schema.slug)
							: mediaLibraryMembership,
					}
				: {},
		);
		const definition = mediaLibraryMemberEntitySchemaSlugs.some((slug) => slug === schema.slug)
			? Object.assign({}, browsed, { userState: mediaUserStatePolicy(schema.slug) })
			: browsed;
		const projected = [...builtinMediaEntitySchemaSlugs, "show-episode", "podcast-episode"].some(
			(slug) => slug === schema.slug,
		)
			? Object.assign({}, definition, {
					eventSchemas: definition.eventSchemas.map((event) =>
						hasConsumptionProjection(event.slug)
							? Object.assign({}, event, { projection: mediaConsumptionProjection })
							: event,
					),
				})
			: definition;
		return editor === undefined ? projected : Object.assign({}, projected, { editor });
	},
);

const relationshipSchemas = builtinRelationshipSchemas();

const streamingProviders = [
	"Netflix",
	"Amazon Prime",
	"Disney+",
	"HBO Max",
	"Apple TV",
	"Peacock",
	"Hulu",
];

const consumedOnSettings = [
	{
		slug: "book",
		noun: "book",
		label: catalogMessage("user-setting.consumed-on.book"),
		hint: catalogMessage("user-setting.consumed-on.book-hint"),
		defaults: ["Paperback", "Hardcover", "Kindle", "Kobo", "Library"],
	},
	{
		slug: "comic-book",
		noun: "comic book",
		defaults: ["Print", "Kindle"],
		label: catalogMessage("user-setting.consumed-on.comic-book"),
		hint: catalogMessage("user-setting.consumed-on.comic-book-hint"),
	},
	{
		slug: "anime",
		noun: "anime",
		defaults: ["Crunchyroll", "Netflix", "HIDIVE"],
		label: catalogMessage("user-setting.consumed-on.anime"),
		hint: catalogMessage("user-setting.consumed-on.anime-hint"),
	},
	{
		slug: "movie",
		noun: "movie",
		label: catalogMessage("user-setting.consumed-on.movie"),
		defaults: [...streamingProviders, "Crunchyroll", "Cinema"],
		hint: catalogMessage("user-setting.consumed-on.movie-hint"),
	},
	{
		slug: "show",
		noun: "show",
		defaults: streamingProviders,
		label: catalogMessage("user-setting.consumed-on.show"),
		hint: catalogMessage("user-setting.consumed-on.show-hint"),
	},
	{
		slug: "manga",
		noun: "manga",
		defaults: ["Print", "Kindle", "Manga Plus"],
		label: catalogMessage("user-setting.consumed-on.manga"),
		hint: catalogMessage("user-setting.consumed-on.manga-hint"),
	},
	{
		slug: "audiobook",
		noun: "audiobook",
		defaults: ["Audible", "Libby", "Spotify"],
		label: catalogMessage("user-setting.consumed-on.audiobook"),
		hint: catalogMessage("user-setting.consumed-on.audiobook-hint"),
	},
	{
		slug: "podcast",
		noun: "podcast",
		label: catalogMessage("user-setting.consumed-on.podcast"),
		hint: catalogMessage("user-setting.consumed-on.podcast-hint"),
		defaults: ["Spotify", "Apple Podcasts", "Pocket Casts", "YouTube"],
	},
	{
		slug: "video-game",
		noun: "video game",
		label: catalogMessage("user-setting.consumed-on.video-game"),
		hint: catalogMessage("user-setting.consumed-on.video-game-hint"),
		defaults: ["Steam", "PlayStation Store", "Xbox Store", "Nintendo eShop", "GOG", "Physical"],
	},
	{
		slug: "music",
		noun: "music",
		label: catalogMessage("user-setting.consumed-on.music"),
		hint: catalogMessage("user-setting.consumed-on.music-hint"),
		defaults: ["Spotify", "Apple Music", "YouTube Music", "Vinyl", "CD"],
	},
	{
		slug: "video",
		noun: "video",
		defaults: ["YouTube", "Twitch", "Vimeo"],
		label: catalogMessage("user-setting.consumed-on.video"),
		hint: catalogMessage("user-setting.consumed-on.video-hint"),
	},
	{
		slug: "visual-novel",
		noun: "visual novel",
		defaults: ["PC", "Nintendo Switch"],
		label: catalogMessage("user-setting.consumed-on.visual-novel"),
		hint: catalogMessage("user-setting.consumed-on.visual-novel-hint"),
	},
] as const;

const rememberedListSettingField = (input: {
	readonly noun: string;
	readonly position: number;
	readonly hint: ManifestText;
	readonly label: ManifestText;
	readonly description: string;
	readonly itemHint: ManifestText;
	readonly itemLabel: ManifestText;
	readonly defaults: readonly string[];
}) => ({
	hint: input.hint,
	label: input.label,
	type: "array" as const,
	position: input.position,
	defaultValue: input.defaults,
	description: `${input.description} suggested when the user logs ${input.noun} activity.`,
	items: {
		hint: input.itemHint,
		label: input.itemLabel,
		type: "string" as const,
		description: "One remembered value.",
	},
});

const consumedOnUserSettingFields = Object.fromEntries(
	consumedOnSettings.map(({ slug, hint, noun, label, defaults }, index) => [
		consumedOnSettingKeys[slug],
		rememberedListSettingField({
			hint,
			noun,
			label,
			defaults,
			position: index + 4,
			description: "Sources",
			itemLabel: catalogMessage("property.source"),
			itemHint: catalogMessage("property.source-hint"),
		}),
	]),
);

const platformUserSettingFields = {
	[platformSettingKeys["video-game"]]: rememberedListSettingField({
		noun: "video game",
		description: "Platforms",
		position: consumedOnSettings.length + 4,
		itemLabel: catalogMessage("property.platform"),
		itemHint: catalogMessage("property.platform-hint"),
		label: catalogMessage("user-setting.platforms.video-game"),
		hint: catalogMessage("user-setting.platforms.video-game-hint"),
		defaults: ["PC", "PlayStation 5", "Xbox Series X|S", "Nintendo Switch", "Steam Deck"],
	}),
};

const COLLECTION_RECOMMENDATIONS_ROUTE = "/collections/$collectionId/recommendations";

const detailPageExport = (slug: string) => ({
	[`${slug}-detail`]: {
		kind: "page" as const,
		settingsSchema: { fields: {} },
		automaticEntityPresentations: false,
		entry: `client/entries/${slug}/screen.tsx`,
	},
});

const mediaPresentationDeclaration = (slug: string) => {
	const owner = mediaPresentationProjection(slug);
	return {
		owner: owner.fields,
		...publishingFields(mediaEntityPresentationSource(slug), { image: "image" }),
		...(owner.include === undefined ? {} : { ownerIncludes: owner.include }),
	};
};

const schemaClient = (slug: string) => ({
	slug,
	entity: {
		detailPage: `${slug}-detail`,
		listPresentation: `${slug}-row`,
		gridPresentation: `${slug}-card`,
		createRoute: mediaEntityCreateRoute(slug),
		presentation: mediaPresentationDeclaration(slug),
	},
	exports: {
		[`${slug}-row`]: {
			kind: "presentation" as const,
			automaticEntityPresentations: false,
			entry: `client/entries/${slug}-row-presentation.ts`,
		},
		[`${slug}-card`]: {
			kind: "presentation" as const,
			automaticEntityPresentations: false,
			entry: `client/entries/${slug}-card-presentation.ts`,
		},
		...detailPageExport(slug),
	},
});

const schemaClients = [
	"show",
	"anime",
	"movie",
	"music",
	"book",
	"manga",
	"podcast",
	"audiobook",
	"comic-book",
	"video-game",
	"visual-novel",
	"video",
	...mediaGroupSlugs,
].map(schemaClient);

const creatorClients = ["person", "company"].map((slug) => ({
	slug,
	exports: detailPageExport(slug),
	entity: {
		detailPage: `${slug}-detail`,
		listPresentation: "media-row",
		gridPresentation: "media-card",
		createRoute: mediaEntityCreateRoute(slug),
		presentation: mediaPresentationDeclaration(slug),
	},
}));

const childClients = ["show-season", "show-episode", "podcast-episode"].map((slug) => ({
	slug,
	exports: detailPageExport(slug),
	entity: { detailPage: `${slug}-detail` },
}));

const entityClients = [...schemaClients, ...creatorClients, ...childClients];

export const mediaPlugin = definePlugin({
	entitySchemas,
	relationshipSchemas,
	savedViews: mediaSavedViews(),
	queries: mediaDeclaredQueries,
	configSchema: mediaConfigSchema,
	startingPoints: mediaStartingPoints,
	calendarSources: mediaCalendarSources(),
	signalSchedules: mediaSignalSchedules(),
	signalSchemas: mediaSignalSchemas("media-monitoring"),
	metadata: {
		icon: "film",
		version: "1.0.0",
		packageId: PLUGIN_PACKAGE_ID,
		name: catalogMessage("plugin.name"),
		description: catalogMessage("plugin.description"),
	},
	userBootstrap: [
		{
			slug: "initialize-workspace",
			description: "Initialize the user's media workspace",
			entities: [{ properties: {}, name: "Media Library", entitySchemaSlug: "media-library" }],
		},
	],
	crons: [
		{
			slug: "media-monitoring",
			schedule: { tier: "infrequent" },
			scriptSlug: "media-monitoring-sweep",
			description: "Refresh monitored provider-backed media",
		},
		{
			slug: "media-trending",
			scriptSlug: "media-trending",
			schedule: { tier: "infrequent" },
			description: "Refresh global media trending rankings",
		},
	],
	httpRateLimits: [
		{ requests: 30, key: "anilist", intervalMs: 60_000, origins: ["https://graphql.anilist.co"] },
		{ requests: 90, key: "spotify", intervalMs: 60_000, origins: ["https://api.spotify.com"] },
		{ requests: 1, intervalMs: 1_000, key: "musicbrainz", origins: ["https://musicbrainz.org"] },
		{ requests: 5, key: "youtube", intervalMs: 1_000, origins: ["https://www.youtube.com"] },
	],
	memberships: [
		{
			slug: "media-library",
			silentEventProperty: "completionSilent",
			targetEntitySchemaSlug: "media-library",
			relationshipSchemaSlug: "in-media-library",
			recordEventSchemaSlug: "add-to-media-library",
			memberEntitySchemaSlugs: [...mediaLibraryMemberEntitySchemaSlugs],
			join: {
				events: true,
				providerImport: true,
				kernelCollectionAdd: true,
				entityCreate: mediaLibraryMemberEntitySchemaSlugs.filter(
					(slug) => !isMediaChildEntitySchemaSlug(slug),
				),
			},
		},
	],
	oauthProviders: [
		{
			scopes: [],
			pkce: "none",
			slug: "anilist",
			clientIdConfigKey: "anilistClientId",
			accessTokenLifetimeSeconds: 31_536_000,
			tokenEndpointAuth: "client_secret_post",
			clientSecretConfigKey: "anilistClientSecret",
			name: catalogMessage("provider.anilist.name"),
			tokenUrl: "https://anilist.co/api/v2/oauth/token",
			authorizeUrl: "https://anilist.co/api/v2/oauth/authorize",
		},
		{
			pkce: "S256",
			slug: "spotify",
			clientIdConfigKey: "spotifyClientId",
			scopes: ["user-read-recently-played"],
			tokenEndpointAuth: "client_secret_basic",
			clientSecretConfigKey: "spotifyClientSecret",
			name: catalogMessage("provider.spotify.name"),
			tokenUrl: "https://accounts.spotify.com/api/token",
			authorizeUrl: "https://accounts.spotify.com/authorize",
		},
	],
	httpOrigins: [
		"https://accounts.spotify.com",
		"https://anilist.co",
		"https://api.audible.com",
		"https://api.audnex.us",
		"https://api.hardcover.app",
		"https://api.igdb.com",
		"https://api.mangaupdates.com",
		"https://api.myanimelist.net",
		"https://api.spotify.com",
		"https://api.themoviedb.org",
		"https://api.trakt.tv",
		"https://api.tvmaze.com",
		"https://api.vndb.org",
		"https://api4.thetvdb.com",
		"https://archive.org",
		"https://*.us.archive.org",
		"https://coverartarchive.org",
		"https://graphql.anilist.co",
		"https://id.twitch.tv",
		"https://itunes.apple.com",
		"https://listen-api.listennotes.com",
		"https://metron.cloud",
		"https://music.youtube.com",
		"https://musicbrainz.org",
		"https://openlibrary.org",
		"https://www.giantbomb.com",
		"https://www.googleapis.com",
		"https://www.youtube.com",
	],
	userSettingsSchema: {
		unknownKeys: "strict",
		fields: {
			allowNsfw: {
				position: 0,
				type: "boolean",
				defaultValue: false,
				label: catalogMessage("property.show-adult-titles"),
				hint: catalogMessage("property.show-adult-titles-hint"),
				description: "Include sexually explicit titles in provider search results.",
			},
			[UPCOMING_ONE_PER_TITLE_SETTING]: {
				position: 2,
				type: "boolean",
				defaultValue: true,
				label: catalogMessage("property.one-upcoming-entry-per-title"),
				hint: catalogMessage("property.one-upcoming-entry-per-title-hint"),
				description: "Show only the next episode or release of each title in Upcoming.",
			},
			[UPCOMING_DAYS_AHEAD_SETTING]: {
				position: 1,
				type: "integer",
				defaultValue: DEFAULT_UPCOMING_DAYS_AHEAD,
				label: catalogMessage("property.upcoming-days-ahead"),
				hint: catalogMessage("property.upcoming-days-ahead-hint"),
				validation: { minimum: 1, maximum: MAX_UPCOMING_DAYS_AHEAD },
				description: "Upcoming on Home shows releases up to this many days ahead.",
			},
			...watchProviderUserSettingFields,
			...consumedOnUserSettingFields,
			...platformUserSettingFields,
		},
	},
	client: {
		homeView: null,
		trackers: mediaTrackers,
		capabilities: ["haptics"],
		entities: Object.fromEntries(entityClients.map(({ slug, entity }) => [slug, entity])),
		assistantStarters: [
			catalogMessage("assistant-starter.watch-next"),
			catalogMessage("assistant-starter.finished-this-month"),
			catalogMessage("assistant-starter.releasing-this-week"),
		],
		collectionPages: {
			recommendations: {
				icon: "layers-3",
				route: COLLECTION_RECOMMENDATIONS_ROUTE,
				entitySchemaSlugs: [...builtinMediaEntitySchemaSlugs],
				label: catalogMessage("collection-page.recommendations.label"),
			},
		},
		gettingStarted: {
			rate: {
				sortOrder: 20,
				title: catalogMessage("getting-started.rate.title"),
				completedBy: { kind: "event", schemaSlug: "review" },
				action: catalogMessage("getting-started.rate.action"),
				opens: { step: "add", kind: "item", search: { rate: "1" } },
			},
			add: {
				sortOrder: 10,
				opens: { kind: "trackers" },
				title: catalogMessage("getting-started.add.title"),
				action: catalogMessage("getting-started.add.action"),
				completedBy: { kind: "relationship", schemaSlug: mediaLibraryMembership.relationshipSlug },
			},
		},
		exports: {
			"show-progress": {
				kind: "component",
				automaticEntityPresentations: false,
				entry: "client/entries/show/progress.tsx",
			},
			"media-row": {
				kind: "presentation",
				automaticEntityPresentations: false,
				entry: "client/entries/media-row-presentation.ts",
			},
			"media-card": {
				kind: "presentation",
				automaticEntityPresentations: false,
				entry: "client/entries/media-card-presentation.ts",
			},
			"short-videos": {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/entries/short-videos/screen.tsx",
			},
			"media-home": {
				kind: "page",
				routes: ["/"],
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/entries/home/screen.tsx",
			},
			"media-entity-editor": {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				routes: Object.keys(mediaEntityEditorRoutes),
				entry: "client/entries/entity-editor/page.tsx",
			},
			"media-collection-recommendations": {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				routes: [COLLECTION_RECOMMENDATIONS_ROUTE],
				entry: "client/entries/collection-recommendations/page.tsx",
			},
			"media-home-trending": {
				kind: "home-section",
				automaticEntityPresentations: false,
				entry: "client/entries/home-sections/trending.tsx",
				sections: {
					trending: { icon: "zap", sortOrder: 40, name: catalogMessage("home.trending.title") },
				},
			},
			"media-home-continue": {
				kind: "home-section",
				automaticEntityPresentations: false,
				entry: "client/entries/home-sections/continue.tsx",
				sections: {
					continue: { icon: "play", sortOrder: 10, name: catalogMessage("home.continue.title") },
				},
			},
			"media-analytics": {
				kind: "analytics-section",
				automaticEntityPresentations: false,
				entry: "client/entries/analytics/section.tsx",
				sections: {
					media: {
						icon: "film",
						sortOrder: 10,
						name: catalogMessage("analytics-section.media.name"),
					},
				},
			},
			"media-home-upcoming": {
				kind: "home-section",
				automaticEntityPresentations: false,
				entry: "client/entries/home-sections/upcoming.tsx",
				sections: {
					upcoming: {
						sortOrder: 20,
						icon: "calendar",
						name: catalogMessage("home.upcoming.title"),
					},
				},
			},
			"media-home-suggestions": {
				kind: "home-section",
				automaticEntityPresentations: false,
				entry: "client/entries/home-sections/suggestions.tsx",
				sections: {
					suggestions: {
						sortOrder: 30,
						icon: "sparkles",
						name: catalogMessage("home-section.suggestions.name"),
					},
				},
			},
			...Object.fromEntries(entityClients.flatMap((client) => Object.entries(client.exports))),
		},
	},
});

export default mediaPlugin;
