import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { createYoutubeMusicClient } from "../../../lib/vendors/youtube-music";
import { buildTrackDetails, buildTrackSearch, buildTrackTranslate } from "./shared";

export default defineProvider({
	entitySchema: "music",
	slug: "music.youtube-music",
	translationInputs: { music: [] },
	name: catalogMessage("provider.youtube-music.name"),
	information: { source: "youtube-music", canonicalLanguage: "en" },
	operations: {
		translate: (input, host) =>
			createYoutubeMusicClient(host, input.language).pipe(
				Effect.flatMap((client) => buildTrackTranslate(client, input.externalId)),
			),
		details: withProviderArtwork((input, host) =>
			createYoutubeMusicClient(host, "en").pipe(
				Effect.flatMap((client) => buildTrackDetails(client, input.externalId)),
			),
		),
		search: (input, host) =>
			createYoutubeMusicClient(host).pipe(
				Effect.flatMap((client) =>
					buildTrackSearch(client, input.query, input.pageSize, input.page),
				),
			),
	},
});
