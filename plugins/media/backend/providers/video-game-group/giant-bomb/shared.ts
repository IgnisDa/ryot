import { defineProviderOperation } from "@ryot-app/plugin-backend-sdk/provider";
import { asArray, asRecord } from "@ryot-app/plugin-backend-sdk/wire";
import { Effect } from "@ryot-app/plugin-kit/effect";

import { MediaSandboxError } from "../../../lib/failures";
import { stringValue } from "../../../lib/records";
import {
	combineDescription,
	extractGiantBombGuid,
	getPrioritizedImage,
	giantBombRequest,
	giantBombSearchItem,
	GUID_PATTERN,
	searchGiantBomb,
} from "../../../lib/vendors/giant-bomb";

export const search = defineProviderOperation("search", (input, host) =>
	searchGiantBomb(host, input, "franchise", "GiantBomb search request failed", (record) =>
		giantBombSearchItem(record, null),
	),
);

const FIELD_LIST = [
	"id",
	"guid",
	"name",
	"deck",
	"description",
	"image",
	"games",
	"site_detail_url",
].join(",");

export const details = defineProviderOperation("details", (input, host) =>
	Effect.gen(function* () {
		if (!GUID_PATTERN.test(input.externalId)) {
			return yield* new MediaSandboxError({
				message: "externalId must be a GiantBomb GUID (e.g., '3030-1')",
			});
		}
		const payload = yield* giantBombRequest(
			host,
			`franchise/${encodeURIComponent(input.externalId)}/`,
			{ field_list: FIELD_LIST },
			"GiantBomb details request failed",
		);
		const franchise = asRecord(payload?.["results"]);
		if (!franchise) {
			return yield* new MediaSandboxError({ message: "GiantBomb returned no franchise data" });
		}
		const name = stringValue(franchise["name"]);
		if (!name) {
			return yield* new MediaSandboxError({
				message: "GiantBomb franchise payload is missing name",
			});
		}

		const primaryImage = getPrioritizedImage(franchise["image"]);
		const franchiseGames = asArray(franchise["games"]);
		const relatedEntities = franchiseGames.flatMap((game, index) => {
			const record = asRecord(game);
			const memberId = extractGiantBombGuid(record?.["api_detail_url"]);
			if (!memberId) {
				return [];
			}
			return [
				{
					externalId: memberId,
					providerSlug: "video-game.giant-bomb",
					relationshipProperties: { order: index + 1 },
					name: stringValue(record?.["name"]) ?? "Loading...",
				},
			];
		});

		return {
			name,
			relatedEntityGroups: [
				{
					entities: relatedEntities,
					direction: "outgoing" as const,
					synchronization: "authoritative" as const,
					coverage: { status: "complete" as const },
					relationshipSchemaSlug: "video-game-group-to-video-game",
				},
			],
			properties: {
				parts: franchiseGames.length,
				sourceUrl: stringValue(franchise["site_detail_url"]),
				description: yield* combineDescription(franchise["deck"], franchise["description"]),
				images: primaryImage
					? [{ url: primaryImage, type: "remote" as const, purpose: "cover" as const }]
					: [],
			},
		};
	}),
);
