import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { createYoutubeMusicClient } from "../../../lib/vendors/youtube-music";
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
			createYoutubeMusicClient(host, "en").pipe(
				Effect.flatMap((client) => buildAlbumRelated(client, input)),
			),
		translate: (input, host) =>
			createYoutubeMusicClient(host, input.language).pipe(
				Effect.flatMap((client) => buildAlbumTranslate(client, input.externalId)),
			),
		details: withProviderArtwork((input, host) =>
			createYoutubeMusicClient(host, "en").pipe(
				Effect.flatMap((client) => buildAlbumDetails(client, input.externalId)),
			),
		),
		search: (input, host) =>
			createYoutubeMusicClient(host).pipe(
				Effect.flatMap((client) =>
					buildAlbumSearch(client, input.query, input.pageSize, input.page),
				),
			),
	},
});
