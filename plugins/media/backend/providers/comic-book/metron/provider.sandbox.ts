import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search } from "./shared";

export default defineProvider({
	slug: "comic-book.metron",
	entitySchema: "comic-book",
	information: { source: "metron" },
	name: catalogMessage("provider.metron.name"),
	operations: { search, details: withProviderArtwork(details) },
});
