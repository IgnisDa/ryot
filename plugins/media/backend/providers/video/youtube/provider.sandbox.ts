import { defineProvider } from "@ryot-io/plugin-backend-sdk/provider";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { createYoutubeClient } from "../../../lib/vendors/youtube";
import { buildVideoDetails, buildVideoSearch, buildVideoTranslate } from "./shared";

export default defineProvider({
	slug: "video.youtube",
	entitySchema: "video",
	translationInputs: { video: [] },
	name: catalogMessage("provider.youtube.name"),
	information: { source: "youtube", canonicalLanguage: "en" },
	operations: {
		search: (input, host) =>
			createYoutubeClient(host).pipe(Effect.flatMap((client) => buildVideoSearch(client, input))),
		translate: (input, host) =>
			createYoutubeClient(host, input.language).pipe(
				Effect.flatMap((client) => buildVideoTranslate(client, input.externalId)),
			),
		details: withProviderArtwork((input, host) =>
			createYoutubeClient(host, "en").pipe(
				Effect.flatMap((client) => buildVideoDetails(client, input.externalId)),
			),
		),
	},
});
