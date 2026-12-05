import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search, translate } from "./shared";

export default defineProvider({
	slug: "podcast.itunes",
	entitySchema: "podcast",
	name: catalogMessage("provider.itunes.name"),
	information: { source: "itunes", canonicalLanguage: "en" },
	operations: { search, translate, details: withProviderArtwork(details) },
	translationInputs: { podcast: [], "podcast-episode": ["parentPodcastExternalId"] },
});
