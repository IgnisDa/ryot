import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { toMediaSandboxError } from "../../../lib/failures";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { tmdbArtworkInventory, tmdbTitleArtworkSections } from "../../../lib/vendors/tmdb";
import { tmdbShowChildPath } from "./child-path";
import { details, related, resolve, search, translate } from "./shared";

export default defineProvider({
	slug: "show.tmdb",
	entitySchema: "show",
	name: catalogMessage("provider.tmdb.name"),
	information: { source: "tmdb", canonicalLanguage: "en" },
	assetInputs: {
		show: [],
		"show-season": ["parentShowExternalId", "seasonNumber"],
		"show-episode": ["parentShowExternalId", "seasonNumber", "episodeNumber"],
	},
	translationInputs: {
		show: [],
		"show-season": ["parentShowExternalId", "seasonNumber"],
		"show-episode": ["parentShowExternalId", "seasonNumber", "episodeNumber"],
	},
	relatedInputs: {
		"show-episode": {
			properties: ["parentShowExternalId", "seasonNumber", "episodeNumber"],
			groups: [
				{
					direction: "incoming",
					synchronization: "authoritative",
					relationshipSchemaSlug: "person-to-show-episode",
				},
			],
		},
	},
	operations: {
		search,
		related,
		resolve,
		translate,
		details: withProviderArtwork(details),
		assets: (input, host) =>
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
					input.entitySchemaSlug === "show-episode"
						? [["stills", "still"]]
						: [["posters", "cover"]],
				);
			}),
	},
});
