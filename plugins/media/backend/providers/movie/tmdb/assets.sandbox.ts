import { defineManifest } from "@ryot-app/plugin-backend-sdk/driver";
import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { tmdbArtworkInventory, tmdbTitleArtworkSections } from "../../../lib/vendors/tmdb";

export const manifest = defineManifest({
	kind: "provider",
	slug: "movie.tmdb.assets",
	name: "TMDB Movie Artwork",
	assetInputs: { movie: [] },
});

export default defineProvider({
	manifest,
	operation: "assets",
	run: (input, host) =>
		tmdbArtworkInventory(host, `/movie/${input.externalId}`, tmdbTitleArtworkSections),
});
