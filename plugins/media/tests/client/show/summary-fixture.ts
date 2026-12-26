import { Result } from "@ryot-io/plugin-kit/effect";
import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import { showRecipes } from "../../../shared/show-recipes";
import { rowsResult } from "../query-result-fixture";
import { servedProviderName } from "../served-names";
import { artworkSummaryFixture } from "../summary-fixture";

const showSummaryFixtureRecipe = bindRecipe(
	showRecipes.summaryRecipe({ reference: { kind: "self" } }),
	{ entityId: "show-1" },
);
export const showSummaryRow = {
	owned: false,
	id: "show-1",
	totalSeasons: 1,
	isCustom: false,
	ownedEpisodes: 0,
	totalEpisodes: 4,
	airedEpisodes: 4,
	userRating: null,
	state: "complete",
	publishYear: 2025,
	restriction: null,
	watchedEpisodes: 1,
	isMonitored: false,
	schemaSlug: "show",
	upcomingEpisodes: 0,
	name: "Adolescence",
	inProgressEpisodes: 0,
	providerRating: 78.25,
	originalLanguage: null,
	isInMediaLibrary: true,
	providerCheckedAt: null,
	productionStatus: "Ended",
	publishDate: "2025-03-13",
	providerName: servedProviderName("tmdb"),
	description: "A four-part limited series.",
	translationStatus: { state: "idle", availability: "none" },
	nextUp: { items: [], pageInfo: { limit: 1, hasMore: false } },
	populationStatus: { state: "succeeded", availability: "complete" },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
	collections: {
		pageInfo: { limit: 6, hasMore: false },
		items: [{ name: "Completed", id: "collection-1" }],
	},
	genres: {
		pageInfo: { limit: 100, hasMore: false },
		items: [
			{ name: "Crime", id: "genre-crime" },
			{ name: "Drama", id: "genre-drama" },
		],
	},
	...artworkSummaryFixture([
		{ type: "remote", purpose: "backdrop", url: "https://images.test/backdrop.jpg" },
		{ type: "remote", purpose: "cover", url: "https://images.test/cover.jpg" },
	]),
	trailers: null,
	watchProviders: [
		{
			link: null,
			country: "GB",
			providers: [{ image: null, name: "Netflix", offers: ["stream"] }],
		},
		{
			country: "US",
			link: "https://www.themoviedb.org/tv/1/watch?locale=US",
			providers: [
				{ name: "Netflix", offers: ["stream"], image: "https://images.test/netflix.jpg" },
				{ image: null, name: "Apple TV", offers: ["rent", "buy"] },
			],
		},
	],
};

const singleRow = (items: readonly unknown[]) =>
	rowsResult(items, { limit: 1, hasMore: false, nextCursor: null });

export const decodeShowSummaryResult = (input: {
	readonly show: readonly Record<string, unknown>[];
	readonly requested: readonly Record<string, unknown>[];
}) =>
	Result.getOrThrow(
		showSummaryFixtureRecipe.decode({
			data: { summary: singleRow(input.show), requested: singleRow(input.requested) },
		}),
	);

export const decodeShowSummary = (overrides: Record<string, unknown> = {}) => {
	const summary = decodeShowSummaryResult({
		requested: [{ schemaSlug: "show" }],
		show: [{ ...showSummaryRow, ...overrides }],
	});
	if (summary.summary === null) {
		throw new Error("Expected a decoded show summary");
	}
	return summary.summary;
};
