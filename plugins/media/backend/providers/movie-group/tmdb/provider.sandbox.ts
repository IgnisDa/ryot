import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { tmdbArtworkInventory } from "../../../lib/vendors/tmdb";
import { details, search, translate } from "./shared";

export default defineProvider({
	slug: "movie-group.tmdb",
	entitySchema: "movie-group",
	assetInputs: { "movie-group": [] },
	translationInputs: { "movie-group": [] },
	name: catalogMessage("provider.tmdb.name"),
	information: { source: "tmdb", canonicalLanguage: "en" },
	operations: {
		search,
		translate,
		details: withProviderArtwork(details),
		assets: (input, host) =>
			tmdbArtworkInventory(host, `/collection/${input.externalId}`, [
				["posters", "cover"],
				["backdrops", "backdrop"],
			]),
	},
});
