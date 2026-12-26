import { defineProvider } from "@ryot-io/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search, translate } from "./shared";

export default defineProvider({
	entitySchema: "anime",
	slug: "anime.myanimelist",
	translationInputs: { anime: [] },
	name: catalogMessage("provider.myanimelist.name"),
	information: { source: "myanimelist", canonicalLanguage: "ja-Latn" },
	operations: { search, translate, details: withProviderArtwork(details) },
});
