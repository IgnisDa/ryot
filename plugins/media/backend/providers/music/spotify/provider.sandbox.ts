import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search } from "./shared";

export default defineProvider({
	slug: "music.spotify",
	entitySchema: "music",
	information: { source: "spotify" },
	name: catalogMessage("provider.spotify.name"),
	operations: { search, details: withProviderArtwork(details) },
});
