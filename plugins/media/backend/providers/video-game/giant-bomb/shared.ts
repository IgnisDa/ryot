import { defineManifest } from "@ryot-app/plugin-backend-sdk/driver";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineProvider, searchPageDetails } from "@ryot-app/plugin-backend-sdk/provider";
import { asArray, asRecord } from "@ryot-app/plugin-backend-sdk/wire";

import type { CreditRoleCode } from "../../../../shared/credit-roles";
import { canonicalGamePlatform } from "../../../../shared/game-platforms";
import { MediaSandboxError } from "../../../lib/failures";
import { mediaGenreGroups } from "../../../lib/media-genres";
import { stringValue } from "../../../lib/records";
import { createRoleAccumulator } from "../../../lib/role-accumulator";
import {
	collectNames,
	combineDescription,
	extractGiantBombGuid,
	extractYear,
	getPrioritizedImage,
	giantBombRequest,
	GUID_PATTERN,
	readResults,
	readTotalItems,
} from "../../../lib/vendors/giant-bomb";

export const manifest = defineManifest({
	kind: "provider",
	name: "GiantBomb",
	slug: "video-game.giant-bomb",
});

const buildPlatformReleases = (platforms: unknown) => {
	if (!Array.isArray(platforms) || platforms.length === 0) {
		return null;
	}
	const releases = platforms.flatMap((platform) => {
		const name = canonicalGamePlatform(stringValue(asRecord(platform)?.["name"]) ?? "");
		return name === null ? [] : [{ name }];
	});
	return releases.length > 0 ? releases : null;
};

export const search = defineProvider({
	manifest,
	operation: "search",
	run: (input, host) =>
		giantBombRequest(
			host,
			"search/",
			{
				resources: "game",
				query: input.query,
				limit: String(input.pageSize),
				offset: String((input.page - 1) * input.pageSize),
			},
			"GiantBomb search request failed",
		).pipe(
			Effect.map((payload) => {
				const items = readResults(payload).flatMap((game) => {
					const record = asRecord(game);
					const externalId = stringValue(record?.["guid"]);
					const name = stringValue(record?.["name"]);
					if (!externalId || !name) {
						return [];
					}
					const publishYear = extractYear(record?.["original_release_date"]);
					const image = getPrioritizedImage(record?.["image"]);
					return [
						{
							externalId,
							title: name,
							...(image === null ? {} : { imageUrl: image }),
							...(publishYear === null ? {} : { metadata: [publishYear] as const }),
						},
					];
				});
				return { items, details: searchPageDetails(input, readTotalItems(payload)) };
			}),
		),
});

const FIELD_LIST = [
	"id",
	"guid",
	"name",
	"deck",
	"image",
	"genres",
	"platforms",
	"developers",
	"publishers",
	"description",
	"site_detail_url",
	"franchises.name",
	"similar_games.name",
	"original_release_date",
	"similar_games.api_detail_url",
	"franchises.api_detail_url",
].join(",");

export const details = defineProvider({
	manifest,
	operation: "details",
	run: (input, host) => {
		if (!GUID_PATTERN.test(input.externalId)) {
			return Effect.fail(
				new MediaSandboxError({ message: "externalId must be a GiantBomb GUID (e.g., '3030-1')" }),
			);
		}
		return Effect.gen(function* () {
			const payload = yield* giantBombRequest(
				host,
				`game/${encodeURIComponent(input.externalId)}/`,
				{ field_list: FIELD_LIST },
				"GiantBomb details request failed",
			);
			const game = asRecord(payload?.["results"]);
			if (!game) {
				return yield* new MediaSandboxError({ message: "GiantBomb returned no game data" });
			}
			const name = stringValue(game["name"]);
			if (!name) {
				return yield* new MediaSandboxError({ message: "GiantBomb game payload is missing name" });
			}
			const rawGenres = game["genres"];
			if (rawGenres !== undefined && rawGenres !== null && !Array.isArray(rawGenres)) {
				return yield* new MediaSandboxError({ message: "GiantBomb genres must be an array" });
			}
			const genres = rawGenres === undefined || rawGenres === null ? null : collectNames(rawGenres);

			const companyAccumulator = createRoleAccumulator();
			const addCompanies = (items: unknown, code: CreditRoleCode) => {
				if (!Array.isArray(items)) {
					return;
				}
				for (const item of items) {
					const record = asRecord(item);
					const guid = stringValue(record?.["guid"]);
					if (!guid) {
						continue;
					}
					companyAccumulator.add({
						externalId: guid,
						providerSlug: "company.giant-bomb",
						name: stringValue(record?.["name"]) ?? "Loading...",
						relationshipProperties: { roles: [], roleCodes: [code] },
					});
				}
			};
			addCompanies(game["developers"], "developer");
			addCompanies(game["publishers"], "publisher");

			const groupAccumulator = createRoleAccumulator();
			for (const franchise of asArray(game["franchises"])) {
				const record = asRecord(franchise);
				const externalId = extractGiantBombGuid(record?.["api_detail_url"]);
				if (!externalId) {
					continue;
				}
				groupAccumulator.add({
					externalId,
					providerSlug: "video-game-group.giant-bomb",
					relationshipProperties: { roles: ["Member"] },
					name: stringValue(record?.["name"]) ?? "Loading...",
				});
			}

			const suggestionByKey = new Map<
				string,
				{ name: string; externalId: string; providerSlug: string }
			>();
			for (const similar of asArray(game["similar_games"])) {
				const record = asRecord(similar);
				const externalId = extractGiantBombGuid(record?.["api_detail_url"]);
				if (!externalId) {
					continue;
				}
				suggestionByKey.set(`video-game.giant-bomb:${externalId}`, {
					externalId,
					providerSlug: "video-game.giant-bomb",
					name: stringValue(record?.["name"]) ?? "Loading...",
				});
			}

			const primaryImage = getPrioritizedImage(game["image"]);

			return {
				name,
				properties: {
					sourceUrl: stringValue(game["site_detail_url"]),
					publishYear: extractYear(game["original_release_date"]),
					platformReleases: buildPlatformReleases(game["platforms"]),
					description: yield* combineDescription(game["deck"], game["description"]),
					images: primaryImage
						? [{ url: primaryImage, type: "remote" as const, purpose: "cover" as const }]
						: [],
				},
				relatedEntityGroups: [
					{
						direction: "incoming" as const,
						entities: companyAccumulator.entities,
						synchronization: "authoritative" as const,
						coverage: { status: "complete" as const },
						relationshipSchemaSlug: "company-to-video-game",
					},
					{
						direction: "incoming" as const,
						entities: groupAccumulator.entities,
						synchronization: "additive" as const,
						coverage: { status: "complete" as const },
						relationshipSchemaSlug: "video-game-group-to-video-game",
					},
					{
						direction: "outgoing" as const,
						entities: [...suggestionByKey.values()],
						synchronization: "authoritative" as const,
						coverage: { status: "complete" as const },
						relationshipSchemaSlug: "media-suggestion",
					},
					...mediaGenreGroups("video-game", genres),
				],
			};
		});
	},
});
