import { defineProvider } from "@ryot-io/plugin-backend-sdk/provider";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { createYoutubeClient } from "../../../lib/vendors/youtube";
import {
	buildAlbumDetails,
	buildAlbumRelated,
	buildAlbumSearch,
	buildAlbumTranslate,
} from "./shared";

export default defineProvider({
	entitySchema: "music-group",
	slug: "music-group.youtube-music",
	translationInputs: { "music-group": [] },
	name: catalogMessage("provider.youtube-music.name"),
	information: { source: "youtube-music", canonicalLanguage: "en" },
	operations: {
		related: (input, host) =>
			createYoutubeClient(host, "en").pipe(
				Effect.flatMap((client) => buildAlbumRelated(client, input)),
			),
		translate: (input, host) =>
			createYoutubeClient(host, input.language).pipe(
				Effect.flatMap((client) => buildAlbumTranslate(client, input.externalId)),
			),
		details: withProviderArtwork((input, host) =>
			createYoutubeClient(host, "en").pipe(
				Effect.flatMap((client) => buildAlbumDetails(client, input.externalId)),
			),
		),
		search: (input, host) =>
			createYoutubeClient(host).pipe(
				Effect.flatMap((client) =>
					buildAlbumSearch(client, input.query, input.pageSize, input.page),
				),
			),
	},
});
