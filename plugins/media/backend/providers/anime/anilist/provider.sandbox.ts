import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search, translate } from "./shared";

export default defineProvider({
	slug: "anime.anilist",
	entitySchema: "anime",
	translationInputs: { anime: [] },
	name: catalogMessage("provider.anilist.name"),
	information: { source: "anilist", canonicalLanguage: "en" },
	operations: { search, translate, details: withProviderArtwork(details) },
});
