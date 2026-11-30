import { defineManifest } from "@ryot-app/plugin-backend-sdk/driver";
import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { tmdbArtworkInventory } from "../../../lib/vendors/tmdb";

export const manifest = defineManifest({
	kind: "provider",
	name: "TMDB Collection Artwork",
	slug: "movie-group.tmdb.assets",
	assetInputs: { "movie-group": [] },
});

export default defineProvider({
	manifest,
	operation: "assets",
	run: (input, host) =>
		tmdbArtworkInventory(host, `/collection/${input.externalId}`, [
			["posters", "cover"],
			["backdrops", "backdrop"],
		]),
});
