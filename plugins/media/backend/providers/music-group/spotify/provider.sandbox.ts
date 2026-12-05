import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, related, search } from "./shared";

export default defineProvider({
	slug: "music-group.spotify",
	entitySchema: "music-group",
	information: { source: "spotify" },
	name: catalogMessage("provider.spotify.name"),
	operations: { search, related, details: withProviderArtwork(details) },
});
