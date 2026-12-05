import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, related, search } from "./shared";

export default defineProvider({
	entitySchema: "music-group",
	slug: "music-group.music-brainz",
	information: { source: "music-brainz" },
	name: catalogMessage("provider.music-brainz.name"),
	operations: { search, related, details: withProviderArtwork(details) },
});
