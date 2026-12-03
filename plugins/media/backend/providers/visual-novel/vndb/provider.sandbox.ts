import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, search } from "./shared";

export default defineProvider({
	slug: "visual-novel.vndb",
	entitySchema: "visual-novel",
	information: { source: "vndb" },
	name: catalogMessage("provider.vndb.name"),
	operations: { search, details: withProviderArtwork(details) },
});
