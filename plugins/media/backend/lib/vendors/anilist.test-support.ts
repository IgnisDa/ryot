import { graphqlTestResponse } from "@ryot-io/plugin-backend-sdk/testing";

import { anilistQueries } from "./anilist";

type AnilistTitle = NonNullable<
	NonNullable<typeof anilistQueries.mediaTranslation.result.Type.Media>["title"]
>;

type Media<Query extends { readonly result: { readonly Type: { readonly Media: unknown } } }> =
	NonNullable<Query["result"]["Type"]["Media"]>;

export const anilistTitle = (
	english: null | string,
	others: Partial<AnilistTitle> = {},
): AnilistTitle => ({ english, native: null, romaji: null, userPreferred: null, ...others });

const mediaDetails = {
	id: 1,
	genres: [],
	status: null,
	isAdult: null,
	startDate: null,
	coverImage: null,
	bannerImage: null,
	description: null,
	averageScore: null,
	title: anilistTitle("Source"),
	recommendations: { nodes: [] },
} as const;

export const animeDetailsMedia = (
	media: Partial<Media<typeof anilistQueries.animeDetails>> = {},
): Media<typeof anilistQueries.animeDetails> => ({
	...mediaDetails,
	type: "ANIME",
	trailer: null,
	episodes: null,
	studios: { nodes: [] },
	nextAiringEpisode: null,
	airingSchedule: { nodes: [], pageInfo: { hasNextPage: false } },
	...media,
});

export const mangaDetailsMedia = (
	media: Partial<Media<typeof anilistQueries.mangaDetails>> = {},
): Media<typeof anilistQueries.mangaDetails> => ({
	...mediaDetails,
	type: "MANGA",
	volumes: null,
	chapters: null,
	...media,
});

export const anilistMediaReference = (
	id: number,
	type: "ANIME" | "MANGA",
	userPreferred: string,
) => ({ id, type, title: anilistTitle(null, { userPreferred }) });

const NULL_DATE = { day: null, year: null, month: null };

export const anilistStaff = (
	staff: Partial<NonNullable<typeof anilistQueries.staffDetails.result.Type.Staff>>,
) =>
	graphqlTestResponse(anilistQueries.staffDetails, {
		Staff: {
			gender: null,
			homeTown: null,
			description: null,
			image: { large: null },
			dateOfBirth: NULL_DATE,
			dateOfDeath: NULL_DATE,
			name: { full: "Creator" },
			staffMedia: { edges: [], pageInfo: { hasNextPage: false } },
			characterMedia: { edges: [], pageInfo: { hasNextPage: false } },
			...staff,
		},
	});
