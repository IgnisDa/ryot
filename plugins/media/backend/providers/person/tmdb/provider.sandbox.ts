import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { tmdbArtworkInventory } from "../../../lib/vendors/tmdb";
import { details, search, translate } from "./shared";

export default defineProvider({
	slug: "person.tmdb",
	entitySchema: "person",
	assetInputs: { person: [] },
	translationInputs: { person: [] },
	name: catalogMessage("provider.tmdb.name"),
	information: { source: "tmdb", canonicalLanguage: "en" },
	operations: {
		search,
		translate,
		details: withProviderArtwork(details),
		assets: (input, host) =>
			tmdbArtworkInventory(host, `/person/${input.externalId}`, [["profiles", "profile"]]),
	},
});
