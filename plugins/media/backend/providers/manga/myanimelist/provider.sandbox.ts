import { defineProvider } from "@ryot-io/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search, translate } from "./shared";

export default defineProvider({
	entitySchema: "manga",
	slug: "manga.myanimelist",
	translationInputs: { manga: [] },
	name: catalogMessage("provider.myanimelist.name"),
	information: { source: "myanimelist", canonicalLanguage: "ja-Latn" },
	operations: { search, translate, details: withProviderArtwork(details) },
});
