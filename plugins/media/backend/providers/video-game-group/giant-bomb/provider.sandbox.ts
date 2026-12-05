import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search } from "./shared";

export default defineProvider({
	entitySchema: "video-game-group",
	slug: "video-game-group.giant-bomb",
	information: { source: "giant-bomb" },
	name: catalogMessage("provider.giant-bomb.name"),
	operations: { search, details: withProviderArtwork(details) },
});
