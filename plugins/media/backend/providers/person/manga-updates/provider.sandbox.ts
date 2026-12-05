import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search } from "./shared";

export default defineProvider({
	entitySchema: "person",
	slug: "person.manga-updates",
	information: { source: "manga-updates" },
	name: catalogMessage("provider.manga-updates.name"),
	operations: { search, details: withProviderArtwork(details) },
});
