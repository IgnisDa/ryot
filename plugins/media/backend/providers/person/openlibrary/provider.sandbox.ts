import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details } from "./shared";

export default defineProvider({
	entitySchema: "person",
	slug: "person.openlibrary",
	information: { source: "openlibrary" },
	name: catalogMessage("provider.openlibrary.name"),
	operations: { details: withProviderArtwork(details) },
});
