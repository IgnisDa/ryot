import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, related, search } from "./shared";

export default defineProvider({
	slug: "person.anilist",
	entitySchema: "person",
	information: { source: "anilist" },
	name: catalogMessage("provider.anilist.name"),
	operations: { search, related, details: withProviderArtwork(details) },
});
