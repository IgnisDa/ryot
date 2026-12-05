import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search } from "./shared";

export default defineProvider({
	slug: "company.tvdb",
	entitySchema: "company",
	information: { source: "tvdb" },
	name: catalogMessage("provider.tvdb.name"),
	operations: { search, details: withProviderArtwork(details) },
});
