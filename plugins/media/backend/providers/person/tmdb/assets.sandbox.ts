import { defineManifest } from "@ryot-app/plugin-backend-sdk/driver";
import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { tmdbArtworkInventory } from "../../../lib/vendors/tmdb";

export const manifest = defineManifest({
	kind: "provider",
	slug: "person.tmdb.assets",
	name: "TMDB Person Artwork",
	assetInputs: { person: [] },
});

export default defineProvider({
	manifest,
	operation: "assets",
	run: (input, host) =>
		tmdbArtworkInventory(host, `/person/${input.externalId}`, [["profiles", "profile"]]),
});
