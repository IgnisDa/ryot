import { defineProvider } from "@ryot-io/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search, translate } from "./shared";

export default defineProvider({
	slug: "podcast.itunes",
	entitySchema: "podcast",
	httpOrigins: ["https://*"],
	name: catalogMessage("provider.itunes.name"),
	information: { source: "itunes", canonicalLanguage: "en" },
	operations: { search, translate, details: withProviderArtwork(details) },
	translationInputs: { podcast: [], "podcast-episode": ["parentPodcastExternalId"] },
});
