import { defineManifest } from "@ryot-app/plugin-backend-sdk/driver";
import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details } from "./shared";

export const manifest = defineManifest({
	kind: "provider",
	name: "IGDB Video Game Details",
	slug: "video-game.igdb.details",
});

export default defineProvider({
	manifest,
	operation: "details",
	run: withProviderArtwork(details.run),
});
