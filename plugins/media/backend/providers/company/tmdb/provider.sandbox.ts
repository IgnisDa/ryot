import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { tmdbArtworkInventory } from "../../../lib/vendors/tmdb";
import { details, related, search } from "./shared";

export default defineProvider({
	slug: "company.tmdb",
	entitySchema: "company",
	assetInputs: { company: [] },
	information: { source: "tmdb" },
	name: catalogMessage("provider.tmdb.name"),
	operations: {
		search,
		related,
		details: withProviderArtwork(details),
		assets: (input, host) =>
			tmdbArtworkInventory(host, `/company/${input.externalId}`, [["logos", "logo"]]),
	},
});
