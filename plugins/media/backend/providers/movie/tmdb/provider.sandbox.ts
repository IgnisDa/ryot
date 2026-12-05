import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { tmdbArtworkInventory, tmdbTitleArtworkSections } from "../../../lib/vendors/tmdb";
import { details, resolve, search, translate } from "./shared";

export default defineProvider({
	slug: "movie.tmdb",
	entitySchema: "movie",
	assetInputs: { movie: [] },
	translationInputs: { movie: [] },
	name: catalogMessage("provider.tmdb.name"),
	information: { source: "tmdb", canonicalLanguage: "en" },
	operations: {
		search,
		resolve,
		translate,
		details: withProviderArtwork(details),
		assets: (input, host) =>
			tmdbArtworkInventory(host, `/movie/${input.externalId}`, tmdbTitleArtworkSections),
	},
});
