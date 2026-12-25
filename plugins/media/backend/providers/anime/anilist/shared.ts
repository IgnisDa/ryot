import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { DateTime, Effect, Option } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError } from "../../../lib/failures";
import { positiveInt } from "../../../lib/records";
import { createRoleAccumulator } from "../../../lib/role-accumulator";
import { searchWithYear } from "../../../lib/search-year";
import { youtubeTrailers } from "../../../lib/trailers";
import {
	anilistConnection,
	anilistMediaDetails,
	anilistQueries,
	anilistRequest,
	searchAnilistMedia,
	translateAnilistMedia,
} from "../../../lib/vendors/anilist";

type Airing = { readonly episode: number; readonly airingAt: number };

export const search = defineProviderOperation("search", (input, host) =>
	searchWithYear(input, (request) => searchAnilistMedia(host, request, "ANIME")),
);

const parseAiringSchedule = (nodes: ReadonlyArray<Airing>, next: null | Airing) => {
	const scheduleByEpisode = new Map<number, string>();
	for (const { episode, airingAt } of next ? [...nodes, next] : nodes) {
		const parsed = DateTime.make(airingAt * 1000);
		if (Option.isSome(parsed)) {
			scheduleByEpisode.set(episode, DateTime.formatIso(parsed.value));
		}
	}
	const schedule = [...scheduleByEpisode.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([episode, airingAt]) => ({ episode, airingAt }));
	return schedule.length > 0 ? schedule : null;
};

export const details = defineProviderOperation("details", (input, host) =>
	anilistMediaDetails(
		host,
		input,
		{ type: "ANIME", label: "anime" },
		anilistQueries.animeDetails,
		(media, mediaId) =>
			Effect.gen(function* () {
				const studios = media.studios?.nodes;
				if (!studios) {
					return yield* new MediaSandboxError({
						message: "AniList studios connection is malformed",
					});
				}
				const companies = createRoleAccumulator();
				for (const studio of studios) {
					if (studio === null) {
						continue;
					}
					companies.add({
						name: studio.name,
						externalId: String(studio.id),
						providerSlug: "company.anilist",
						relationshipProperties: { roles: [], roleCodes: ["studio"] },
					});
				}
				let airing = yield* anilistConnection(
					"airing schedule",
					media.airingSchedule,
					media.airingSchedule?.nodes,
				);
				const airingNodes = [...airing.items];
				for (let page = 2; airing.hasNextPage; page += 1) {
					if (page > 40) {
						return yield* new MediaSandboxError({
							message: "AniList airing schedule exceeds the request budget",
						});
					}
					const schedule = yield* anilistRequest(host, anilistQueries.airingSchedule, {
						page,
						id: mediaId,
					});
					const connection = schedule.Media?.airingSchedule ?? null;
					airing = yield* anilistConnection("airing schedule", connection, connection?.nodes);
					airingNodes.push(...airing.items);
				}
				return {
					relatedEntityGroups: [
						{
							entities: companies.entities,
							direction: "incoming" as const,
							synchronization: "authoritative" as const,
							coverage: { status: "complete" as const },
							relationshipSchemaSlug: "company-to-anime",
						},
					],
					properties: {
						episodes: positiveInt(media.episodes),
						airingSchedule: parseAiringSchedule(airingNodes, media.nextAiringEpisode),
						trailers: youtubeTrailers(
							media.trailer?.site === "youtube"
								? [{ name: null, youtubeId: media.trailer.id }]
								: [],
						),
					},
				};
			}),
	),
);

export const translate = defineProviderOperation("translate", (input, host) =>
	translateAnilistMedia(host, input, "ANIME"),
);
