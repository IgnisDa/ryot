import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, related, search } from "./shared";

export default defineProvider({
	slug: "comic-book-group.metron",
	entitySchema: "comic-book-group",
	information: { source: "metron" },
	name: catalogMessage("provider.metron.name"),
	operations: { search, related, details: withProviderArtwork(details) },
});
