import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, related, search } from "./shared";

export default defineProvider({
	slug: "company.anilist",
	entitySchema: "company",
	information: { source: "anilist" },
	name: catalogMessage("provider.anilist.name"),
	operations: { search, related, details: withProviderArtwork(details) },
});
