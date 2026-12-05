import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search } from "./shared";

export default defineProvider({
	entitySchema: "company",
	slug: "company.hardcover",
	information: { source: "hardcover" },
	name: catalogMessage("provider.hardcover.name"),
	operations: { search, details: withProviderArtwork(details) },
});
