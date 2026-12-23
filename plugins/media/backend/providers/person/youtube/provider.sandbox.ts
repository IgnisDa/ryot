import { defineProvider } from "@ryot-io/plugin-backend-sdk/provider";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { createYoutubeClient } from "../../../lib/vendors/youtube";
import { buildChannelDetails, buildChannelSearch, buildChannelTranslate } from "./shared";

export default defineProvider({
	slug: "person.youtube",
	entitySchema: "person",
	translationInputs: { person: [] },
	name: catalogMessage("provider.youtube.name"),
	information: { source: "youtube", canonicalLanguage: "en" },
	operations: {
		search: (input, host) =>
			createYoutubeClient(host).pipe(Effect.flatMap((client) => buildChannelSearch(client, input))),
		translate: (input, host) =>
			createYoutubeClient(host, input.language).pipe(
				Effect.flatMap((client) => buildChannelTranslate(client, input.externalId)),
			),
		details: withProviderArtwork((input, host) =>
			createYoutubeClient(host, "en").pipe(
				Effect.flatMap((client) => buildChannelDetails(client, input)),
			),
		),
	},
});
