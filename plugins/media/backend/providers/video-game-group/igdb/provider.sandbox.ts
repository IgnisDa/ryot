import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search } from "./shared";

export default defineProvider({
	slug: "video-game-group.igdb",
	information: { source: "igdb" },
	entitySchema: "video-game-group",
	name: catalogMessage("provider.igdb.name"),
	operations: { search, details: withProviderArtwork(details) },
});
