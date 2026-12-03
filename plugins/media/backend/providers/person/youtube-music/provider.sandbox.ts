import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { createYoutubeMusicClient } from "../../../lib/vendors/youtube-music";
import {
	buildArtistDetails,
	buildArtistRelated,
	buildArtistSearch,
	buildArtistTranslate,
} from "./shared";

export default defineProvider({
	entitySchema: "person",
	slug: "person.youtube-music",
	translationInputs: { person: [] },
	name: catalogMessage("provider.youtube-music.name"),
	information: { source: "youtube-music", canonicalLanguage: "en" },
	operations: {
		related: (input, host) =>
			createYoutubeMusicClient(host, "en").pipe(
				Effect.flatMap((client) => buildArtistRelated(client, input)),
			),
		translate: (input, host) =>
			createYoutubeMusicClient(host, input.language).pipe(
				Effect.flatMap((client) => buildArtistTranslate(client, input.externalId)),
			),
		details: withProviderArtwork((input, host) =>
			createYoutubeMusicClient(host, "en").pipe(
				Effect.flatMap((client) => buildArtistDetails(client, input.externalId)),
			),
		),
		search: (input, host) =>
			createYoutubeMusicClient(host).pipe(
				Effect.flatMap((client) =>
					buildArtistSearch(client, input.query, input.pageSize, input.page),
				),
			),
	},
});
