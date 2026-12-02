import { Result } from "@ryot-app/plugin-client-sdk/effect";
import { bindRecipe } from "@ryot-app/ryotql-recipes/test-utils";

import { podcastRecipes } from "../../../shared/podcast-recipes";
import { headlineTotals, rowsResult } from "../query-result-fixture";
import { servedProviderName } from "../served-names";
import { artworkSummaryFixture } from "../summary-fixture";

const rows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(items, { limit: 100, hasMore: false, nextCursor: null });
const podcastSummaryFixtureRecipe = bindRecipe(
	podcastRecipes.summaryRecipe({ reference: { kind: "self" } }),
	{ entityId: "podcast-1" },
);
const podcastOverviewFixtureRecipe = bindRecipe(
	podcastRecipes.overviewRecipe({ reference: { kind: "self" } }),
	{ entityId: "podcast-1" },
);
const podcastActivityFixtureRecipe = bindRecipe(
	podcastRecipes.activityRecipe({ reference: { kind: "self" } }),
	{ entityId: "podcast-1" },
);
export const podcastSummaryRow = {
	owned: false,
	airingAt: null,
	id: "podcast-1",
	isCustom: false,
	ownedEpisodes: 0,
	publishYear: 2014,
	name: "Reply All",
	totalEpisodes: 412,
	isMonitored: false,
	airedEpisodes: 400,
	upcomingEpisodes: 0,
	watchedEpisodes: 183,
	state: "in_progress",
	providerRating: 72.5,
	inProgressEpisodes: 1,
	schemaSlug: "podcast",
	airingSourceUrl: null,
	isInMediaLibrary: true,
	providerCheckedAt: null,
	productionStatus: "Ended",
	publishDate: "2014-11-18",
	description: "A show about the internet.",
	providerName: servedProviderName("listen-notes"),
	translationStatus: { state: "idle", availability: "none" },
	nextUp: { items: [], pageInfo: { limit: 1, hasMore: false } },
	populationStatus: { state: "succeeded", availability: "complete" },
	collections: { items: [], pageInfo: { limit: 6, hasMore: false } },
	...artworkSummaryFixture([
		{ type: "remote", purpose: "cover", url: "https://images.test/reply-all.jpg" },
	]),
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
	genres: {
		pageInfo: { limit: 100, hasMore: false },
		items: [{ name: "Technology", id: "genre-technology" }],
	},
};

export const decodePodcastSummary = (overrides: Record<string, unknown> = {}) => {
	const decoded = Result.getOrThrow(
		podcastSummaryFixtureRecipe.decode({
			data: {
				requested: rows([{ schemaSlug: "podcast" }]),
				summary: rows([{ ...podcastSummaryRow, ...overrides }]),
			},
		}),
	);
	if (decoded.summary === null) {
		throw new Error("Expected a decoded podcast summary");
	}
	return decoded.summary;
};

export const decodePodcastOverview = (
	input: { readonly unlinkedCreators?: readonly Record<string, string>[] } = {},
) =>
	Result.getOrThrow(
		podcastOverviewFixtureRecipe.decode({
			data: {
				people: rows([]),
				companies: rows([]),
				recommendations: rows([]),
				creators: rows([
					{
						unlinkedCreators: input.unlinkedCreators ?? [
							{ name: "PJ Vogt", roleCode: "artist" },
							{ name: "Gimlet Media", roleCode: "publisher" },
						],
					},
				]),
			},
		}),
	);

export const podcastCoverageRow = {
	id: "podcast-1",
	upcomingTotal: 0,
	episodeTotal: 400,
	watchedTotal: 183,
};

export const decodePodcastActivity = (
	input: { readonly coverage?: readonly Record<string, unknown>[] } = {},
) =>
	Result.getOrThrow(
		podcastActivityFixtureRecipe.decode({
			data: {
				seasonEvents: rows([]),
				episodeEvents: rows([]),
				watchDayReviews: rows([]),
				episodeProgress: rows([]),
				collectionEvents: rows([]),
				coverage: rows(input.coverage ?? [podcastCoverageRow]),
				watchDays: {
					items: [],
					type: "aggregate",
					pageInfo: { limit: 1000, hasMore: false, nextCursor: null },
				},
				totals: rows([
					{
						...headlineTotals(input.coverage ?? [podcastCoverageRow]),
						completionCount: 4,
						historyEventCount: 0,
						consumedAmount: 9150,
						unknownAmountCount: 2,
						consumptionProcessing: "ready",
					},
				]),
				parentEvents: rows([
					{
						text: null,
						rating: null,
						properties: {},
						timeSpent: null,
						startedOn: null,
						isSpoiler: null,
						consumedOn: null,
						dateUnknown: null,
						entityId: "entity-1",
						sessionEntityId: null,
						id: "podcast-complete",
						eventSchemaSlug: "complete",
						createdAt: "2025-11-06T12:00:05.000Z",
						occurredAt: "2025-11-06T12:00:00.000Z",
					},
				]),
			},
		}),
	);
