import { zipEntrySchema } from "@ryot-io/plugin-backend-sdk/fflate";
import {
	defineExecutableAlternatives,
	defineOperationReference,
} from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";
import { JsonValue } from "@ryot-io/plugin-kit/schema";

import { MediaSourceInput, MediaSourceResult } from "./collection-schemas";
import { MediaIntegrationArtifactResult } from "./process";

const source = <const Slug extends string>(operationSlug: Slug) =>
	defineOperationReference({ operationSlug, input: MediaSourceInput, output: MediaSourceResult });
export const mediaSources = defineExecutableAlternatives({
	stage: "settings",
	id: "source-parser",
	references: {
		imdb: source("import.imdb"),
		igdb: source("import.igdb"),
		plex: source("import.plex"),
		trakt: source("import.trakt"),
		movary: source("import.movary"),
		anilist: source("import.anilist"),
		grouvee: source("import.grouvee"),
		netflix: source("import.netflix"),
		spotify: source("import.spotify"),
		youtube: source("import.youtube"),
		jellyfin: source("import.jellyfin"),
		watcharr: source("import.watcharr"),
		goodreads: source("import.goodreads"),
		hardcover: source("import.hardcover"),
		storygraph: source("import.storygraph"),
		myanimelist: source("import.myanimelist"),
		media_tracker: source("import.media_tracker"),
		"trakt-export": source("import.trakt-export"),
		audiobookshelf: source("import.audiobookshelf"),
		"media-history": source("import.media-history"),
	},
});
export const MediaControlInput = Schema.Union([
	Schema.Struct({ artifactHandle: Schema.String, action: Schema.Literal("settings") }),
	Schema.Struct({
		key: Schema.String,
		action: Schema.Literal("directory"),
		after: Schema.NullOr(Schema.Finite),
	}),
]);
export const MediaControlOutput = Schema.Struct({
	next: Schema.NullOr(Schema.Finite),
	entries: Schema.Array(zipEntrySchema),
	settings: Schema.Record(Schema.String, JsonValue),
});
export const mediaControl = defineOperationReference({
	input: MediaControlInput,
	output: MediaControlOutput,
	operationSlug: "import.control",
});
export const mediaMerge = defineOperationReference({
	input: MediaSourceInput,
	output: MediaSourceResult,
	operationSlug: "import.merge",
});

const integration = <const Slug extends string>(operationSlug: Slug) =>
	defineOperationReference({
		operationSlug,
		input: Schema.Unknown,
		output: MediaIntegrationArtifactResult,
	});
export const mediaIntegrations = defineExecutableAlternatives({
	stage: "settings",
	id: "integration-adapter",
	references: {
		"integration.emby": integration("integration.emby"),
		"integration.kodi": integration("integration.kodi"),
		"integration.komga": integration("integration.komga"),
		"integration.anilist": integration("integration.anilist"),
		"integration.spotify": integration("integration.spotify"),
		"integration.youtube": integration("integration.youtube"),
		"integration.plex-sink": integration("integration.plex-sink"),
		"integration.plex-yank": integration("integration.plex-yank"),
		"integration.emby-inventory": integration("integration.emby-inventory"),
		"integration.audiobookshelf": integration("integration.audiobookshelf"),
		"integration.jellyfin-sink-tmdb": integration("integration.jellyfin-sink-tmdb"),
		"integration.jellyfin-sink-tvdb": integration("integration.jellyfin-sink-tvdb"),
		"integration.streaming-websites": integration("integration.streaming-websites"),
		"integration.jellyfin-inventory": integration("integration.jellyfin-inventory"),
	},
});
