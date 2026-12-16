import { expect } from "bun:test";

import { BunFileSystem } from "@effect/platform-bun";
import { httpOriginAllows } from "@ryot-io/contract/modules/plugins/http-origins";
import {
	AuthoredPluginManifest,
	pluginNetworkAccess,
} from "@ryot-io/contract/modules/plugins/manifest";
import { AuthoredEntityBrowserAddAction } from "@ryot-io/contract/modules/saved-views/schemas";
import { assert } from "@ryot-io/testing/assert";
import { anyOf, arrayContaining, objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { it, layer } from "@voila.dev/effect-bun-test";
import { Effect, FileSystem, Schema } from "effect";

import googleBooksProvider from "../backend/providers/book/google-books/provider.sandbox";
import igdbProvider from "../backend/providers/video-game/igdb/provider.sandbox";
import refreshTargetsDefinition from "../backend/workflows/media-refresh-targets.sandbox";
import { consumptionRollup } from "../shared/consumption-rollup";
import {
	isMediaChildEntitySchemaSlug,
	mediaEntityEditors,
	mediaEntityEditRoutePattern,
} from "../shared/media-entity-editors";
import {
	builtinMediaEntitySchemaSlugs,
	mediaFoldEventSchemaSlugs,
	mediaLibraryEligibleEntitySchemaSlugs,
	mediaLibraryMemberEntitySchemaSlugs,
} from "../shared/media-schema-slugs";
import { catalogMessage } from "../shared/messages.generated";
import { consumedOnSettingKeys, platformSettingKeys } from "../shared/remembered-lists";
import { declaredManifest } from "../tests/declared-manifest";
import { mediaPlugin } from "./plugin";
import { mediaSavedViews } from "./saved-views";

const refreshTargetsManifest = refreshTargetsDefinition.manifest;

layer(BunFileSystem.layer)((test) => {
	test.effect(
		"declares descriptive metadata for each discovered provider",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const entries = yield* fs.glob("backend/providers/**/*.sandbox.ts", {
					root: process.cwd(),
				});
				const filesByProvider = new Map<string, string[]>();
				for (const entry of entries) {
					const segments = entry.slice("backend/providers/".length).split("/");
					const file = segments.at(-1);
					assert(file && segments.length > 1);
					const providerSlug = segments.slice(0, -1).join(".");
					filesByProvider.set(providerSlug, [
						...(filesByProvider.get(providerSlug) ?? []),
						file.replace(".sandbox.ts", ""),
					]);
				}

				expect(sortBy([...filesByProvider.keys()])).toEqual(
					sortBy(declaredManifest.providers.map(({ slug }) => slug)),
				);
				const associatedScripts: string[] = [];
				for (const provider of declaredManifest.providers) {
					const files = filesByProvider.get(provider.slug) ?? [];
					expect(files).toContain("provider");
					associatedScripts.push(
						...files
							.filter((file) => file !== "provider")
							.map((file) => `${provider.slug}.${file}`),
					);
				}
				expect(sortBy(associatedScripts)).toEqual([
					"movie.tmdb.trending",
					"music.youtube-music.history",
					"show.tmdb.trending",
				]);
			}),
		testTimeout,
	);
});

it.effect(
	"declares the complete media-owned source",
	() =>
		Effect.gen(function* () {
			yield* Schema.decodeEffect(AuthoredPluginManifest)(mediaPlugin);
			expect(mediaPlugin.client).toEqual<unknown>({
				homeView: null,
				entities: anyOf(Object),
				trackers: objectContaining({
					"all-movies": objectContaining({ search: ["movie"] }),
					"all-books": objectContaining({ suggested: true, search: ["book"] }),
				}),
				analyticsSections: {
					media: {
						icon: "film",
						sortOrder: 10,
						exportName: "media-analytics",
						name: catalogMessage("analytics-section.media.name"),
					},
				},
				assistantStarters: [
					catalogMessage("assistant-starter.watch-next"),
					catalogMessage("assistant-starter.finished-this-month"),
					catalogMessage("assistant-starter.releasing-this-week"),
				],
				collectionPages: {
					recommendations: {
						icon: "layers-3",
						route: "/collections/$collectionId/recommendations",
						entitySchemaSlugs: [...builtinMediaEntitySchemaSlugs],
						label: catalogMessage("collection-page.recommendations.label"),
					},
				},
				homeSections: {
					trending: {
						icon: "zap",
						sortOrder: 40,
						exportName: "media-home-trending",
						name: catalogMessage("home.trending.title"),
					},
					continue: {
						icon: "play",
						sortOrder: 10,
						exportName: "media-home-continue",
						name: catalogMessage("home.continue.title"),
					},
					upcoming: {
						sortOrder: 20,
						icon: "calendar",
						exportName: "media-home-upcoming",
						name: catalogMessage("home.upcoming.title"),
					},
					suggestions: {
						sortOrder: 30,
						icon: "sparkles",
						exportName: "media-home-suggestions",
						name: catalogMessage("home-section.suggestions.name"),
					},
				},
				routes: {
					"/": "media-home",
					"/book/new": "media-entity-editor",
					"/show/new": "media-entity-editor",
					"/anime/new": "media-entity-editor",
					"/manga/new": "media-entity-editor",
					"/movie/new": "media-entity-editor",
					"/music/new": "media-entity-editor",
					"/genre/new": "media-entity-editor",
					"/person/new": "media-entity-editor",
					"/company/new": "media-entity-editor",
					"/podcast/new": "media-entity-editor",
					"/audiobook/new": "media-entity-editor",
					"/book-group/new": "media-entity-editor",
					"/comic-book/new": "media-entity-editor",
					"/video-game/new": "media-entity-editor",
					"/movie-group/new": "media-entity-editor",
					"/music-group/new": "media-entity-editor",
					"/show-season/new": "media-entity-editor",
					"/visual-novel/new": "media-entity-editor",
					"/show-episode/new": "media-entity-editor",
					"/audiobook-group/new": "media-entity-editor",
					"/podcast-episode/new": "media-entity-editor",
					"/comic-book-group/new": "media-entity-editor",
					"/video-game-group/new": "media-entity-editor",
					"/collections/$collectionId/recommendations": "media-collection-recommendations",
					...Object.fromEntries(
						Object.keys(mediaEntityEditors).map((slug) => [
							mediaEntityEditRoutePattern(slug),
							"media-entity-editor",
						]),
					),
				},
				exports: {
					"show-progress": {
						kind: "component",
						automaticEntityPresentations: false,
						entry: "client/entries/show/progress.tsx",
					},
					"show-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/show-row-presentation.ts",
					},
					"book-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/book-row-presentation.ts",
					},
					"anime-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/anime-row-presentation.ts",
					},
					"manga-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/manga-row-presentation.ts",
					},
					"show-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/show-card-presentation.ts",
					},
					"media-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/media-row-presentation.ts",
					},
					"movie-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/movie-row-presentation.ts",
					},
					"music-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/music-row-presentation.ts",
					},
					"book-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/book-card-presentation.ts",
					},
					"anime-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/anime-card-presentation.ts",
					},
					"manga-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/manga-card-presentation.ts",
					},
					"media-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/media-card-presentation.ts",
					},
					"movie-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/movie-card-presentation.ts",
					},
					"music-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/music-card-presentation.ts",
					},
					"podcast-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/podcast-row-presentation.ts",
					},
					"podcast-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/podcast-card-presentation.ts",
					},
					"media-analytics": {
						kind: "analytics-section",
						automaticEntityPresentations: false,
						entry: "client/entries/analytics/section.tsx",
					},
					"audiobook-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/audiobook-row-presentation.ts",
					},
					"audiobook-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/audiobook-card-presentation.ts",
					},
					"comic-book-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/comic-book-row-presentation.ts",
					},
					"video-game-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/video-game-row-presentation.ts",
					},
					"book-group-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/book-group-row-presentation.ts",
					},
					"media-home-continue": {
						kind: "home-section",
						automaticEntityPresentations: false,
						entry: "client/entries/home-sections/continue.tsx",
					},
					"media-home-upcoming": {
						kind: "home-section",
						automaticEntityPresentations: false,
						entry: "client/entries/home-sections/upcoming.tsx",
					},
					"media-home-trending": {
						kind: "home-section",
						automaticEntityPresentations: false,
						entry: "client/entries/home-sections/trending.tsx",
					},
					"comic-book-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/comic-book-card-presentation.ts",
					},
					"video-game-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/video-game-card-presentation.ts",
					},
					"movie-group-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/movie-group-row-presentation.ts",
					},
					"book-group-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/book-group-card-presentation.ts",
					},
					"music-group-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/music-group-row-presentation.ts",
					},
					"visual-novel-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/visual-novel-row-presentation.ts",
					},
					"movie-group-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/movie-group-card-presentation.ts",
					},
					"music-group-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/music-group-card-presentation.ts",
					},
					"visual-novel-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/visual-novel-card-presentation.ts",
					},
					"media-home-suggestions": {
						kind: "home-section",
						automaticEntityPresentations: false,
						entry: "client/entries/home-sections/suggestions.tsx",
					},
					"audiobook-group-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/audiobook-group-row-presentation.ts",
					},
					"media-home": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/home/screen.tsx",
					},
					"show-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/show/screen.tsx",
					},
					"book-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/book/screen.tsx",
					},
					"audiobook-group-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/audiobook-group-card-presentation.ts",
					},
					"comic-book-group-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/comic-book-group-row-presentation.ts",
					},
					"video-game-group-row": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/video-game-group-row-presentation.ts",
					},
					"anime-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/anime/screen.tsx",
					},
					"manga-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/manga/screen.tsx",
					},
					"movie-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/movie/screen.tsx",
					},
					"music-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/music/screen.tsx",
					},
					"comic-book-group-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/comic-book-group-card-presentation.ts",
					},
					"video-game-group-card": {
						kind: "presentation",
						automaticEntityPresentations: false,
						entry: "client/entries/video-game-group-card-presentation.ts",
					},
					"person-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/person/screen.tsx",
					},
					"podcast-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/podcast/screen.tsx",
					},
					"company-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/company/screen.tsx",
					},
					"audiobook-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/audiobook/screen.tsx",
					},
					"comic-book-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/comic-book/screen.tsx",
					},
					"video-game-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/video-game/screen.tsx",
					},
					"book-group-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/book-group/screen.tsx",
					},
					"movie-group-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/movie-group/screen.tsx",
					},
					"music-group-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/music-group/screen.tsx",
					},
					"media-entity-editor": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/entity-editor/page.tsx",
					},
					"visual-novel-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/visual-novel/screen.tsx",
					},
					"audiobook-group-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/audiobook-group/screen.tsx",
					},
					"comic-book-group-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/comic-book-group/screen.tsx",
					},
					"video-game-group-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/video-game-group/screen.tsx",
					},
					"media-collection-recommendations": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/collection-recommendations/page.tsx",
					},
				},
			});
			const registrations = mediaPlugin.client.entities;
			expect(Object.keys(registrations)).toHaveLength(mediaSavedViews().length);
			const dedicatedRenderers: Record<string, unknown> = {
				show: {
					createRoute: "/show/new",
					detailPage: "show-detail",
					listPresentation: "show-row",
					gridPresentation: "show-card",
				},
				book: {
					createRoute: "/book/new",
					detailPage: "book-detail",
					listPresentation: "book-row",
					gridPresentation: "book-card",
				},
				anime: {
					createRoute: "/anime/new",
					detailPage: "anime-detail",
					listPresentation: "anime-row",
					gridPresentation: "anime-card",
				},
				manga: {
					createRoute: "/manga/new",
					detailPage: "manga-detail",
					listPresentation: "manga-row",
					gridPresentation: "manga-card",
				},
				movie: {
					createRoute: "/movie/new",
					detailPage: "movie-detail",
					listPresentation: "movie-row",
					gridPresentation: "movie-card",
				},
				music: {
					createRoute: "/music/new",
					detailPage: "music-detail",
					listPresentation: "music-row",
					gridPresentation: "music-card",
				},
				person: {
					createRoute: "/person/new",
					detailPage: "person-detail",
					listPresentation: "media-row",
					gridPresentation: "media-card",
				},
				company: {
					createRoute: "/company/new",
					detailPage: "company-detail",
					listPresentation: "media-row",
					gridPresentation: "media-card",
				},
				podcast: {
					createRoute: "/podcast/new",
					detailPage: "podcast-detail",
					listPresentation: "podcast-row",
					gridPresentation: "podcast-card",
				},
				audiobook: {
					createRoute: "/audiobook/new",
					detailPage: "audiobook-detail",
					listPresentation: "audiobook-row",
					gridPresentation: "audiobook-card",
				},
				"comic-book": {
					createRoute: "/comic-book/new",
					detailPage: "comic-book-detail",
					listPresentation: "comic-book-row",
					gridPresentation: "comic-book-card",
				},
				"video-game": {
					createRoute: "/video-game/new",
					detailPage: "video-game-detail",
					listPresentation: "video-game-row",
					gridPresentation: "video-game-card",
				},
				"book-group": {
					createRoute: "/book-group/new",
					detailPage: "book-group-detail",
					listPresentation: "book-group-row",
					gridPresentation: "book-group-card",
				},
				"movie-group": {
					createRoute: "/movie-group/new",
					detailPage: "movie-group-detail",
					listPresentation: "movie-group-row",
					gridPresentation: "movie-group-card",
				},
				"music-group": {
					createRoute: "/music-group/new",
					detailPage: "music-group-detail",
					listPresentation: "music-group-row",
					gridPresentation: "music-group-card",
				},
				"visual-novel": {
					createRoute: "/visual-novel/new",
					detailPage: "visual-novel-detail",
					listPresentation: "visual-novel-row",
					gridPresentation: "visual-novel-card",
				},
				"audiobook-group": {
					createRoute: "/audiobook-group/new",
					detailPage: "audiobook-group-detail",
					listPresentation: "audiobook-group-row",
					gridPresentation: "audiobook-group-card",
				},
				"comic-book-group": {
					createRoute: "/comic-book-group/new",
					detailPage: "comic-book-group-detail",
					listPresentation: "comic-book-group-row",
					gridPresentation: "comic-book-group-card",
				},
				"video-game-group": {
					createRoute: "/video-game-group/new",
					detailPage: "video-game-group-detail",
					listPresentation: "video-game-group-row",
					gridPresentation: "video-game-group-card",
				},
			};
			for (const [slug, registration] of Object.entries(registrations)) {
				expect(registration).toMatchObject(
					dedicatedRenderers[slug] ?? {
						listPresentation: "media-row",
						gridPresentation: "media-card",
					},
				);
			}
			expect(mediaPlugin.entitySchemas.map(({ slug }) => slug)).toContain("media-library");
			expect(mediaPlugin.relationshipSchemas.map(({ slug }) => slug)).toContain("in-media-library");
			expect(
				mediaPlugin.entitySchemas.find(({ slug }) => slug === "media-library"),
			).toEqual<unknown>(objectContaining({ userState: { deniedOperations: ["clear", "merge"] } }));
			expect(mediaPlugin.configSchema.unknownKeys).toBe("strict");
			expect(sortBy(Object.keys(mediaPlugin.configSchema.fields))).toEqual(
				sortBy([
					"metronUsername",
					"twitchClientId",
					"traktClientId",
					"anilistClientId",
					"spotifyClientId",
					"tvdbApiKey",
					"malClientId",
					"metronPassword",
					"tmdbAccessToken",
					"hardcoverApiKey",
					"giantBombApiKey",
					"twitchClientSecret",
					"googleBooksApiKey",
					"listennotesApiKey",
					"anilistClientSecret",
					"spotifyClientSecret",
					"progressUpdateThresholdHours",
				]),
			);
			expect(mediaPlugin.configSchema.fields.tmdbAccessToken?.secret).toBe(true);
			expect(mediaPlugin.configSchema.fields.anilistClientSecret?.secret).toBe(true);
			expect(mediaPlugin.configSchema.fields.progressUpdateThresholdHours?.defaultValue).toBe(2);
			expect(mediaPlugin.httpRateLimits).toEqual([
				{
					requests: 30,
					key: "anilist",
					intervalMs: 60000,
					origins: ["https://graphql.anilist.co"],
				},
				{ requests: 90, key: "spotify", intervalMs: 60000, origins: ["https://api.spotify.com"] },
				{ requests: 1, intervalMs: 1000, key: "musicbrainz", origins: ["https://musicbrainz.org"] },
			]);
			expect(mediaPlugin.httpRateLimits.flatMap(({ origins }) => origins)).not.toContain(
				"https://coverartarchive.org",
			);
			for (const coverArtHop of [
				"https://coverartarchive.org",
				"https://archive.org",
				"https://ia800505.us.archive.org",
			]) {
				expect(
					(declaredManifest.httpOrigins ?? []).some((declared) =>
						httpOriginAllows(declared, coverArtHop),
					),
				).toBe(true);
			}
			expect(pluginNetworkAccess(declaredManifest).serverUrlFields).toEqual({
				config: [],
				importSources: {
					plex: ["apiUrl"],
					jellyfin: ["apiUrl"],
					media_tracker: ["apiUrl"],
					audiobookshelf: ["apiUrl"],
				},
				integrationProviders: {
					komga: ["baseUrl"],
					radarr: ["baseUrl"],
					sonarr: ["baseUrl"],
					plex_yank: ["baseUrl"],
					jellyfin_push: ["baseUrl"],
					audiobookshelf: ["baseUrl"],
					emby_inventory: ["baseUrl"],
					jellyfin_inventory: ["baseUrl"],
				},
			});
			expect(declaredManifest.providers).toHaveLength(52);
			expect(declaredManifest.integrationProviders).toHaveLength(16);
			expect(mediaPlugin.oauthProviders).toEqual([
				{
					scopes: [],
					pkce: "none",
					slug: "anilist",
					clientIdConfigKey: "anilistClientId",
					accessTokenLifetimeSeconds: 31536000,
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
			]);
			expect(
				declaredManifest.integrationProviders.find(({ slug }) => slug === "anilist"),
			).toMatchObject({
				lot: "yank",
				entitlement: "pro",
				scriptSlug: "integration",
				plan: { selections: { "integration-adapter": { value: "integration.anilist" } } },
				settingsSchema: {
					fields: {
						syncAnime: { type: "boolean", defaultValue: true },
						syncManga: { type: "boolean", defaultValue: true },
						account: {
							type: "string",
							validation: { required: true },
							format: { provider: "anilist", kind: "oauth-connection" },
						},
					},
				},
			});
			expect(
				declaredManifest.integrationProviders.find(({ slug }) => slug === "spotify"),
			).toMatchObject({
				lot: "yank",
				entitlement: "pro",
				scriptSlug: "integration",
				plan: { selections: { "integration-adapter": { value: "integration.spotify" } } },
				settingsSchema: {
					fields: {
						account: {
							type: "string",
							validation: { required: true },
							format: { provider: "spotify", kind: "oauth-connection" },
						},
					},
				},
			});
			expect(googleBooksProvider.manifest).toMatchObject({
				searchOptionsSchema: { unknownKeys: "strict" },
			});
			expect(igdbProvider.manifest).toMatchObject({
				searchOptionsSchema: {
					unknownKeys: "strict",
					fields: {
						themeIds: { type: "enum-array", choices: { kind: "dynamic", source: "themes" } },
						genreIds: { type: "enum-array", choices: { kind: "dynamic", source: "genres" } },
						platformIds: { type: "enum-array", choices: { kind: "dynamic", source: "platforms" } },
						gameModeIds: { type: "enum-array", choices: { kind: "dynamic", source: "gameModes" } },
						gameTypeIds: { type: "enum-array", choices: { kind: "dynamic", source: "gameTypes" } },
						releaseDateRegionIds: {
							type: "enum-array",
							choices: { kind: "dynamic", source: "releaseDateRegions" },
						},
					},
				},
			});
			expect(igdbProvider.manifest.providerOperations).toContain("search-options");
			expect(mediaPlugin.userBootstrap).toEqual([
				{
					slug: "initialize-workspace",
					description: "Initialize the user's media workspace",
					entities: [{ properties: {}, name: "Media Library", entitySchemaSlug: "media-library" }],
				},
			]);
			expect(declaredManifest.importSources.map(({ slug }) => slug)).toEqual([
				"spotify",
				"netflix",
				"goodreads",
				"storygraph",
				"hardcover",
				"anilist",
				"trakt",
				"imdb",
				"igdb",
				"grouvee",
				"watcharr",
				"media-history",
				"movary",
				"myanimelist",
				"jellyfin",
				"plex",
				"audiobookshelf",
				"media_tracker",
			]);
			expect(mediaPlugin.crons).toEqual([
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
				{
					slug: "media-suggestion-sources",
					schedule: { tier: "infrequent" },
					scriptSlug: "media-suggestion-sources-sweep",
					description: "Fetch full details of finished media so suggestions have recommendations",
				},
			]);
			expect(declaredManifest.workflows).toContainEqual({
				slug: "media-trending",
				scriptSlug: "media-trending",
			});
			expect(declaredManifest.workflows).toContainEqual({
				slug: "media-monitoring-sweep",
				scriptSlug: "media-monitoring-sweep",
			});
			expect(declaredManifest.workflows).toContainEqual({
				slug: "media-suggestion-sources-sweep",
				scriptSlug: "media-suggestion-sources-sweep",
			});

			expect(refreshTargetsManifest).toMatchObject({
				kind: "operation",
				slug: "media-refresh-targets",
			});
			expect(
				yield* Effect.forEach(mediaPlugin.savedViews, ({ slug, settings }) =>
					Effect.map(
						Schema.decodeEffect(AuthoredEntityBrowserAddAction)(settings["addAction"]),
						(addAction) => {
							assert(addAction.type === "provider-search");
							return { slug, entitySchemaSlug: addAction.schema.slug };
						},
					),
				),
			).toEqual<unknown>([
				{ slug: "all-people", entitySchemaSlug: "person" },
				{ slug: "all-companies", entitySchemaSlug: "company" },
				{ slug: "all-shows", entitySchemaSlug: "show" },
				{ slug: "all-books", entitySchemaSlug: "book" },
				{ slug: "all-movies", entitySchemaSlug: "movie" },
				{ slug: "all-music", entitySchemaSlug: "music" },
				{ slug: "all-manga", entitySchemaSlug: "manga" },
				{ slug: "all-anime", entitySchemaSlug: "anime" },
				{ slug: "all-podcasts", entitySchemaSlug: "podcast" },
				{ slug: "all-audiobooks", entitySchemaSlug: "audiobook" },
				{ slug: "all-video-games", entitySchemaSlug: "video-game" },
				{ slug: "all-comic-books", entitySchemaSlug: "comic-book" },
				{ slug: "all-book-series", entitySchemaSlug: "book-group" },
				{ slug: "all-movie-series", entitySchemaSlug: "movie-group" },
				{ slug: "all-music-albums", entitySchemaSlug: "music-group" },
				{ slug: "all-visual-novels", entitySchemaSlug: "visual-novel" },
				{ slug: "all-audiobook-series", entitySchemaSlug: "audiobook-group" },
				{ slug: "all-comic-book-series", entitySchemaSlug: "comic-book-group" },
				{ slug: "all-video-game-franchises", entitySchemaSlug: "video-game-group" },
			]);
			expect(
				declaredManifest.providers.find(({ slug }) => slug === "book.google-books"),
			).toEqual<unknown>(objectContaining({ rootEntitySchemaSlug: "book" }));
			expect(mediaPlugin.entitySchemas.map(({ slug }) => slug).sort()).toEqual(
				[...mediaLibraryEligibleEntitySchemaSlugs, "genre"].sort(),
			);
		}),
	testTimeout,
);

it("derives missing publish years only for API media creates and updates", () => {
	expect(declaredManifest.hooks.find(({ slug }) => slug === "media.custom-publish-year")).toEqual({
		stage: "before",
		causationSources: ["api"],
		slug: "media.custom-publish-year",
		scriptSlug: "media.custom-publish-year",
		name: "Derive custom media publish year",
		targets: builtinMediaEntitySchemaSlugs.flatMap((entitySchemaSlug) => [
			{ entitySchemaSlug, resource: "entity", operation: "create", owner: { kind: "self" } },
			{ entitySchemaSlug, resource: "entity", operation: "update", owner: { kind: "self" } },
		]),
	});
});

it("declares genres as provider-backed entities with outgoing media relationships", () => {
	expect(mediaPlugin.entitySchemas.find(({ slug }) => slug === "genre")).toEqual({
		icon: "tags",
		slug: "genre",
		eventSchemas: [],
		editor: { relationships: [] },
		propertiesSchema: { fields: {} },
		name: catalogMessage("entity-schema.genre.name"),
	});
	expect(declaredManifest.providers.find(({ slug }) => slug === "genre.media-catalog")).toEqual({
		slug: "genre.media-catalog",
		rootEntitySchemaSlug: "genre",
		name: catalogMessage("provider.media-catalog.name"),
		information: { source: "media-catalog", canonicalLanguage: "en" },
	});
	expect(
		mediaPlugin.relationshipSchemas.filter(
			({ targetEntitySchemaSlug }) => targetEntitySchemaSlug === "genre",
		),
	).toEqual(
		[
			"book",
			"comic-book",
			"anime",
			"movie",
			"show",
			"manga",
			"audiobook",
			"podcast",
			"video-game",
			"music",
			"visual-novel",
		].map((sourceEntitySchemaSlug) => ({
			sourceEntitySchemaSlug,
			userWritePolicy: "source-owner",
			targetEntitySchemaSlug: "genre",
			propertiesSchema: { fields: {} },
			slug: `${sourceEntitySchemaSlug}-to-genre`,
			name: catalogMessage("relationship-schema.genres.name"),
		})),
	);
	for (const slug of builtinMediaEntitySchemaSlugs) {
		expect(mediaEntityEditors[slug]?.relationships).toContainEqual({
			direction: "outgoing",
			slug: `${slug}-to-genre`,
		});
	}
	expect(mediaEntityEditors.genre).toEqual({ relationships: [] });
	expect(mediaLibraryMemberEntitySchemaSlugs).not.toContain("genre");
	expect(mediaPlugin.savedViews.map(({ name }) => name)).not.toContain("All Genres");
	expect(mediaPlugin.client.entities).not.toHaveProperty("genre");
});

it("declares library membership for member creates, imports, events, and collection adds", () => {
	expect(mediaPlugin.memberships).toEqual([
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
	]);
	expect(
		declaredManifest.hooks.filter(({ scriptSlug }) => scriptSlug.includes("library-membership")),
	).toEqual([]);
});

it("declares ownership sync only for integrations that import ownership", () => {
	expect(
		declaredManifest.integrationProviders
			.filter((provider) => "syncCopies" in provider.settingsSchema.fields)
			.map(({ slug }) => slug),
	).toEqual(["komga", "plex_yank", "audiobookshelf"]);
});

it("reacts to kernel collection data only in user-scoped after hooks", () => {
	const observers = declaredManifest.hooks.flatMap((hook) =>
		hook.targets.flatMap((target) =>
			target.owner.kind !== "self"
				? [
						{
							target,
							slug: hook.slug,
							stage: hook.stage,
							executionScope: "executionScope" in hook ? hook.executionScope : null,
						},
					]
				: [],
		),
	);
	const membershipTarget = {
		resource: "event",
		operation: "create",
		owner: { kind: "kernel" },
		entitySchemaSlug: "collection",
		eventSchemaSlug: "add-entity-to-collection",
	};
	expect(observers).toEqual<unknown>([
		{ stage: "after", executionScope: "user", target: membershipTarget, slug: "media.radarr-push" },
		{
			stage: "after",
			executionScope: "user",
			slug: "media.review-created",
			target: { ...membershipTarget, eventSchemaSlug: "review" },
		},
		{ stage: "after", executionScope: "user", target: membershipTarget, slug: "media.sonarr-push" },
	]);
});

it("binds deterministic episodic sessions at policy position 200", () => {
	const hooks = declaredManifest.hooks.filter(
		({ scriptSlug }) => scriptSlug === "media.episodic-session",
	);

	expect(hooks).toHaveLength(1);
	expect(hooks[0]).toMatchObject({
		position: 200,
		stage: "before",
		slug: "media.episodic-session",
	});
	expect(
		hooks
			.flatMap(({ targets }) =>
				targets.flatMap((target) =>
					target.resource === "event"
						? [`${target.entitySchemaSlug}:${target.eventSchemaSlug}:${target.operation}`]
						: [],
				),
			)
			.sort(),
	).toEqual(
		[
			"show:backlog:create",
			"show:complete:create",
			"show:dropped:create",
			"show:on_hold:create",
			"show-episode:progress:create",
			"show-episode:complete:create",
			"show-episode:progress:update",
			"show-episode:complete:update",
			"podcast:backlog:create",
			"podcast:complete:create",
			"podcast:dropped:create",
			"podcast:on_hold:create",
			"podcast-episode:progress:create",
			"podcast-episode:complete:create",
			"podcast-episode:progress:update",
			"podcast-episode:complete:update",
		].sort(),
	);
});

const owner = { kind: "self" };
const historyFold = (
	entitySchemaSlug: string,
	...entityProperties: ReadonlyArray<{
		readonly entitySchemaSlug: string;
		readonly properties: ReadonlyArray<string>;
	}>
) => ({
	rollups: [consumptionRollup],
	scriptSlug: "fold.media-history",
	subject: { owner, entitySchemaSlug },
	events: mediaFoldEventSchemaSlugs.map((eventSchemaSlug) => ({ owner, eventSchemaSlug })),
	entityProperties: entityProperties.map((read) => ({
		owner,
		properties: read.properties,
		entitySchemaSlug: read.entitySchemaSlug,
	})),
});
const episodeReads = (entitySchemaSlug: string) => ({
	entitySchemaSlug,
	properties: ["airingAt", "episodeNumber", "publishDate"],
});
const titleReads = (entitySchemaSlug: string, ...status: ReadonlyArray<string>) => ({
	entitySchemaSlug,
	properties: [...status, "publishDate", "publishYear"],
});

it("folds media history on every library member schema, replaying on what the fold reads and rolling up consumption", () => {
	const folds = new Map(
		declaredManifest.folds.map((fold) => [fold.subject.entitySchemaSlug, fold] as const),
	);
	expect([...folds.keys()].sort()).toEqual([...mediaLibraryMemberEntitySchemaSlugs].sort());
	expect(folds.get("show")).toEqual<unknown>(
		historyFold("show", titleReads("show", "productionStatus"), episodeReads("show-episode")),
	);
	expect(folds.get("podcast")).toEqual<unknown>(
		historyFold(
			"podcast",
			titleReads("podcast", "productionStatus"),
			episodeReads("podcast-episode"),
		),
	);
	expect(folds.get("book")).toEqual<unknown>(historyFold("book", titleReads("book")));
	expect(folds.get("show-episode")).toEqual<unknown>(
		historyFold("show-episode", { properties: ["publishDate"], entitySchemaSlug: "show-episode" }),
	);
	expect(folds.get("person")).toEqual<unknown>(historyFold("person"));
});

it("replays each library member on every release property its schema declares", () => {
	const fields = new Map(
		mediaPlugin.entitySchemas.map(({ slug, propertiesSchema }) => [
			slug,
			Object.keys(propertiesSchema.fields),
		]),
	);
	for (const { subject, entityProperties } of declaredManifest.folds) {
		for (const { properties, entitySchemaSlug } of entityProperties) {
			expect(fields.get(entitySchemaSlug)).toEqual<unknown>(arrayContaining([...properties]));
		}
		const own = entityProperties.find(
			({ entitySchemaSlug }) => entitySchemaSlug === subject.entitySchemaSlug,
		);
		const releases = ["publishDate", "publishYear"].filter((property) =>
			fields.get(subject.entitySchemaSlug)?.includes(property),
		);
		expect(own?.properties ?? [], subject.entitySchemaSlug).toEqual<unknown>(
			arrayContaining(releases),
		);
	}
});

it("does not automatically retry external pushes or notifications", () => {
	const hooks = declaredManifest.hooks.filter(({ slug }) =>
		[
			"media.radarr-push",
			"media.sonarr-push",
			"media.notification",
			"media.jellyfin-push",
		].includes(slug),
	);
	expect(hooks).toHaveLength(4);
	for (const hook of hooks) {
		expect(hook).toMatchObject({
			stage: "after",
			retry: { maxAttempts: 1, externalIdempotency: "none" },
		});
	}
});

it("edits credits from media, membership from groups, and children under a fixed parent", () => {
	const editors = Object.fromEntries(
		mediaPlugin.entitySchemas.flatMap(({ slug, editor }) => (editor ? [[slug, editor]] : [])),
	);
	expect(editors).toEqual(mediaEntityEditors);
	expect(editors["person"]).toEqual({ relationships: [] });
	expect(editors["company"]).toEqual({ relationships: [] });
	expect(editors["movie"]?.relationships).toEqual([
		{ direction: "outgoing", slug: "movie-to-genre" },
		{ direction: "incoming", slug: "person-to-movie" },
		{ direction: "incoming", slug: "company-to-movie" },
	]);
	expect(editors["music-group"]?.relationships).toEqual([
		{ direction: "outgoing", slug: "music-group-to-music" },
		{ direction: "incoming", slug: "person-to-music-group" },
		{ direction: "incoming", slug: "company-to-music-group" },
	]);
	expect(editors["movie-group"]?.relationships).toEqual([
		{ direction: "outgoing", slug: "movie-group-to-movie" },
	]);
	for (const [slug, relationshipSlug] of [
		["show-season", "show-to-show-season"],
		["show-episode", "show-season-to-show-episode"],
		["podcast-episode", "podcast-to-podcast-episode"],
	] as const) {
		expect(editors[slug]).toEqual({
			deletable: true,
			relationships: [{ direction: "parent", slug: relationshipSlug }],
		});
		expect(
			mediaPlugin.relationshipSchemas.find((schema) => schema.slug === relationshipSlug)
				?.userWritePolicy,
		).toBe("source-owner");
	}
});

it("declares viewing country, upcoming controls, and unbounded where-you-consume and platform lists", () => {
	const fields = new Map(Object.entries(mediaPlugin.userSettingsSchema.fields));
	const keys = [...Object.values(consumedOnSettingKeys), ...Object.values(platformSettingKeys)];
	expect(sortBy([...fields.keys()], (key) => key)).toEqual(
		sortBy(
			["allowNsfw", "upcomingDaysAhead", "upcomingOnePerTitle", "viewingRegion", ...keys],
			(key) => key,
		),
	);
	expect(fields.get("allowNsfw")).toMatchObject({ position: 0 });
	expect(fields.get("upcomingDaysAhead")).toMatchObject({
		position: 1,
		type: "integer",
		defaultValue: 14,
		validation: { minimum: 1, maximum: 365 },
	});
	expect(fields.get("upcomingOnePerTitle")).toMatchObject({
		position: 2,
		type: "boolean",
		defaultValue: true,
	});
	expect(fields.get("viewingRegion")).toMatchObject({
		position: 3,
		type: "enum",
		defaultValue: "auto",
		choices: { kind: "static" },
		validation: { required: true },
		label: catalogMessage("property.viewing-country"),
	});
	for (const choice of [
		{ value: "auto", label: catalogMessage("choice.automatic-browser-region") },
		{ value: "US", kind: "region" },
		{ value: "GB", kind: "region" },
		{ value: "IN", kind: "region" },
	] as const) {
		expect(mediaPlugin.userSettingsSchema.fields.viewingRegion.choices.values).toContainEqual(
			choice,
		);
	}
	expect(new Set([...fields.values()].map(({ position }) => position)).size).toBe(16);
	for (const key of keys) {
		expect(fields.get(key)).toMatchObject({ type: "array", items: { type: "string" } });
		expect(fields.get(key)).not.toHaveProperty("validation");
	}
	expect(fields.get("consumedOnVideoGame")).toMatchObject({
		label: catalogMessage("user-setting.consumed-on.video-game"),
		defaultValue: ["Steam", "PlayStation Store", "Xbox Store", "Nintendo eShop", "GOG", "Physical"],
	});
	expect(fields.get("platformsVideoGame")).toMatchObject({
		label: catalogMessage("user-setting.platforms.video-game"),
		defaultValue: ["PC", "PlayStation 5", "Xbox Series X|S", "Nintendo Switch", "Steam Deck"],
	});
	expect(fields.get("consumedOnMovie")).toMatchObject({
		defaultValue: [
			"Netflix",
			"Amazon Prime",
			"Disney+",
			"HBO Max",
			"Apple TV",
			"Peacock",
			"Hulu",
			"Crunchyroll",
			"Cinema",
		],
	});
});
