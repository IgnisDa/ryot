import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, resolve, search } from "./shared";

export default defineProvider({
	entitySchema: "book",
	slug: "book.openlibrary",
	information: { source: "openlibrary" },
	name: catalogMessage("provider.openlibrary.name"),
	operations: { search, resolve, details: withProviderArtwork(details) },
});
