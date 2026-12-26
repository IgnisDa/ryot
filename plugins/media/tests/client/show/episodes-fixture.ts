import { Result } from "@ryot-io/plugin-kit/effect";
import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import { showSeasonEpisodesRecipe, showSeasonsRecipe } from "../../../shared/show-recipes";
import { rowsResult } from "../query-result-fixture";

const showSeasonsFixtureRecipe = bindRecipe(showSeasonsRecipe({ reference: { kind: "self" } }), {
	entityId: "show-1",
});
const showSeasonEpisodesFixtureRecipe = bindRecipe(
	showSeasonEpisodesRecipe({ reference: { kind: "self" } }),
	{ limit: 60, containerId: "season-1" },
);
export const showEpisodeRow = {
	runtime: 66,
	position: null,
	airingAt: null,
	id: "episode-1",
	seasonNumber: 1,
	episodeNumber: 1,
	state: "complete",
	restriction: null,
	progressPercent: null,
	airingSourceUrl: null,
	publishDate: "2025-03-13",
	schemaSlug: "show-episode",
	name: "Episode 1: The Arrest",
	assetStatus: { state: "idle", availability: "none" },
	description: "A thirteen-year-old is arrested at dawn.",
	translationStatus: { state: "idle", availability: "none" },
	populationStatus: { state: "succeeded", availability: "complete" },
	image: { type: "remote", url: "https://images.test/episode-1.jpg" },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
};

export const showSeasonRow = {
	id: "season-1",
	episodeTotal: 1,
	watchedTotal: 1,
	seasonNumber: 1,
	upcomingTotal: 0,
	name: "Season 1",
	restriction: null,
	schemaSlug: "show-season",
	releaseDate: "2025-03-13",
	description: "The complete limited series.",
	assetStatus: { state: "idle", availability: "none" },
	translationStatus: { state: "idle", availability: "none" },
	populationStatus: { state: "succeeded", availability: "complete" },
	image: { type: "remote", url: "https://images.test/season-1.jpg" },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
};

export const decodeShowSeasonsResult = (input: {
	readonly show?: null | Record<string, unknown>;
	readonly seasons?: readonly Record<string, unknown>[];
}) => {
	const seasons = input.seasons ?? [showSeasonRow];
	const seasonNumbers = seasons.flatMap((season) =>
		typeof season.seasonNumber === "number" && Number.isFinite(season.seasonNumber)
			? [season.seasonNumber]
			: [],
	);
	const show =
		input.show === null
			? []
			: [
					{
						id: "show-1",
						restriction: null,
						schemaSlug: "show",
						name: "Adolescence",
						episodeOrders: null,
						seasonTotal: seasons.length,
						translationStatus: { state: "idle", availability: "none" },
						populationStatus: { state: "succeeded", availability: "complete" },
						relatedPopulationStatus: { state: "succeeded", availability: "complete" },
						lastSeasonNumber: seasonNumbers.length === 0 ? null : Math.max(...seasonNumbers),
						...input.show,
					},
				];
	return Result.getOrThrow(
		showSeasonsFixtureRecipe.decode({
			data: {
				show: rowsResult(show, { limit: 1, hasMore: false, nextCursor: null }),
				seasons: rowsResult(seasons, { limit: 40, hasMore: false, nextCursor: null }),
			},
		}),
	);
};

export const decodeShowSeasonEpisodesResult = (
	input: {
		readonly nextCursor?: null | string;
		readonly episodes?: readonly Record<string, unknown>[];
	} = {},
) =>
	Result.getOrThrow(
		showSeasonEpisodesFixtureRecipe.decode({
			data: {
				episodes: rowsResult(input.episodes ?? [showEpisodeRow], {
					limit: 60,
					nextCursor: input.nextCursor ?? null,
					hasMore: (input.nextCursor ?? null) !== null,
				}),
			},
		}),
	);
