import { defineManifest } from "@ryot-app/plugin-backend-sdk/driver";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { toMediaSandboxError } from "../../../lib/failures";
import { tmdbArtworkInventory, tmdbTitleArtworkSections } from "../../../lib/vendors/tmdb";
import { tmdbShowChildPath } from "./child-path";

export const manifest = defineManifest({
	kind: "provider",
	slug: "show.tmdb.assets",
	name: "TMDB Show Artwork",
	assetInputs: {
		show: [],
		"show-season": ["parentShowExternalId", "seasonNumber"],
		"show-episode": ["parentShowExternalId", "seasonNumber", "episodeNumber"],
	},
});

export default defineProvider({
	manifest,
	operation: "assets",
	run: (input, host) =>
		Effect.gen(function* () {
			if (input.entitySchemaSlug === "show") {
				return yield* tmdbArtworkInventory(
					host,
					`/tv/${input.externalId}`,
					tmdbTitleArtworkSections,
				);
			}
			const path = yield* Effect.try({
				catch: toMediaSandboxError,
				try: () => tmdbShowChildPath(input),
			});
			return yield* tmdbArtworkInventory(
				host,
				path,
				input.entitySchemaSlug === "show-episode" ? [["stills", "still"]] : [["posters", "cover"]],
			);
		}),
});
