import { defineProvider } from "@ryot-io/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, related, search, searchOptions } from "./shared";

export default defineProvider({
	slug: "video-game.igdb",
	entitySchema: "video-game",
	information: { source: "igdb" },
	name: catalogMessage("provider.igdb.name"),
	operations: {
		search,
		related,
		"search-options": searchOptions,
		details: withProviderArtwork(details),
	},
	searchOptionsSchema: {
		unknownKeys: "strict",
		fields: {
			themeIds: {
				type: "enum-array",
				description: "IGDB theme IDs",
				label: { key: "property.themes" },
				choices: { kind: "dynamic", source: "themes" },
			},
			genreIds: {
				type: "enum-array",
				description: "IGDB genre IDs",
				label: { key: "property.genres" },
				choices: { kind: "dynamic", source: "genres" },
			},
			platformIds: {
				type: "enum-array",
				description: "IGDB platform IDs",
				label: { key: "property.platforms" },
				choices: { kind: "dynamic", source: "platforms" },
			},
			gameModeIds: {
				type: "enum-array",
				description: "IGDB game mode IDs",
				label: { key: "property.game-modes" },
				choices: { kind: "dynamic", source: "gameModes" },
			},
			gameTypeIds: {
				type: "enum-array",
				description: "IGDB game type IDs",
				label: { key: "property.game-types" },
				choices: { kind: "dynamic", source: "gameTypes" },
			},
			releaseDateRegionIds: {
				type: "enum-array",
				label: { key: "property.release-regions" },
				description: "IGDB release date region IDs",
				choices: { kind: "dynamic", source: "releaseDateRegions" },
			},
			allowGamesWithParent: {
				type: "boolean",
				label: { key: "property.allow-games-with-a-parent" },
				hint: { key: "property.allow-games-with-a-parent-hint" },
				description: "Include game versions that have a parent game",
			},
		},
	},
});
