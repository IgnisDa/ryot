import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search } from "./shared";

export default defineProvider({
	slug: "company.igdb",
	entitySchema: "company",
	information: { source: "igdb" },
	name: catalogMessage("provider.igdb.name"),
	operations: { search, details: withProviderArtwork(details) },
});
