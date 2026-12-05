import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search } from "./shared";

export default defineProvider({
	entitySchema: "anime",
	slug: "anime.myanimelist",
	information: { source: "myanimelist" },
	name: catalogMessage("provider.myanimelist.name"),
	operations: { search, details: withProviderArtwork(details) },
});
