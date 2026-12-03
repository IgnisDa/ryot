import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search } from "./shared";

export default defineProvider({
	entitySchema: "podcast",
	slug: "podcast.listennotes",
	information: { source: "listennotes" },
	name: catalogMessage("provider.listen-notes.name"),
	operations: { search, details: withProviderArtwork(details) },
});
