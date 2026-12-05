import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search } from "./shared";

export default defineProvider({
	entitySchema: "music",
	slug: "music.music-brainz",
	information: { source: "music-brainz" },
	name: catalogMessage("provider.music-brainz.name"),
	operations: { search, details: withProviderArtwork(details) },
});
