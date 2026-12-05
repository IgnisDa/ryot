import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, resolve, search } from "./shared";

export default defineProvider({
	entitySchema: "book",
	slug: "book.hardcover",
	information: { source: "hardcover" },
	name: catalogMessage("provider.hardcover.name"),
	operations: { search, resolve, details: withProviderArtwork(details) },
});
