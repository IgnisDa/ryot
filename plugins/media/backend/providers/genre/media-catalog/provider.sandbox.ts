import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { genreDetails, genreResolve, genreSearch } from "./shared";

export default defineProvider({
	entitySchema: "genre",
	slug: "genre.media-catalog",
	name: catalogMessage("provider.media-catalog.name"),
	information: { source: "media-catalog", canonicalLanguage: "en" },
	operations: { search: genreSearch, details: genreDetails, resolve: genreResolve },
});
