import { defineManifest } from "@ryot-app/plugin-backend-sdk/driver";
import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { tmdbArtworkInventory } from "../../../lib/vendors/tmdb";

export const manifest = defineManifest({
	kind: "provider",
	slug: "company.tmdb.assets",
	name: "TMDB Company Artwork",
	assetInputs: { company: [] },
});

export default defineProvider({
	manifest,
	operation: "assets",
	run: (input, host) =>
		tmdbArtworkInventory(host, `/company/${input.externalId}`, [["logos", "logo"]]),
});
