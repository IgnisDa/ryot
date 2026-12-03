import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search, translate } from "./shared";

export default defineProvider({
	slug: "movie-group.tvdb",
	entitySchema: "movie-group",
	translationInputs: { "movie-group": [] },
	name: catalogMessage("provider.tvdb.name"),
	information: { source: "tvdb", canonicalLanguage: "en" },
	operations: { search, translate, details: withProviderArtwork(details) },
});
