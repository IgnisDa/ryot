import { defineProvider } from "@ryot-io/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search } from "./shared";

export default defineProvider({
	entitySchema: "book-group",
	slug: "book-group.hardcover",
	information: { source: "hardcover" },
	name: catalogMessage("provider.hardcover.name"),
	operations: { search, details: withProviderArtwork(details) },
});
