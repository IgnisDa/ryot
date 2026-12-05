import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search } from "./shared";

export default defineProvider({
	slug: "audiobook-group.audible",
	entitySchema: "audiobook-group",
	information: { source: "audible" },
	name: catalogMessage("provider.audible.name"),
	operations: { search, details: withProviderArtwork(details) },
});
