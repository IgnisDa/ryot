import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import { rowsResult } from "../query-result-fixture";
import { servedProviderName } from "../served-names";
import { artworkSummaryFixture, decodeMediaSummaryResult } from "../summary-fixture";
import { groupFixtureRecipes } from "./recipes";

const GROUP_MEMBER_PAGE_LIMIT = 20;

const groupSummaryRow = {
	parts: 5,
	...artworkSummaryFixture([]),
	id: "group-1",
	memberCount: 5,
	isCustom: false,
	restriction: null,
	isMonitored: false,
	isInMediaLibrary: true,
	providerCheckedAt: null,
	completedMemberCount: 2,
	schemaSlug: "movie-group",
	name: "The Matrix Collection",
	providerName: servedProviderName("tmdb"),
	description: "Humanity against the machines.",
	sourceUrl: "https://tmdb.test/collection/2344",
	translationStatus: { state: "idle", availability: "none" },
	populationStatus: { state: "succeeded", availability: "complete" },
	collections: { items: [], pageInfo: { limit: 6, hasMore: false } },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
	memberImage: { type: "remote", purpose: "cover", url: "https://images.test/matrix.jpg" },
};

export const decodeGroupSummary = (overrides: Record<string, unknown> = {}) => {
	const { summary } = decodeMediaSummaryResult(
		bindRecipe(groupFixtureRecipes.summaryRecipe({ reference: { kind: "self" } }), {
			entityId: "group-1",
		}),
		{ requested: [{ schemaSlug: "movie-group" }], summary: [{ ...groupSummaryRow, ...overrides }] },
	);
	if (summary === null) {
		throw new Error("Expected a decoded group summary");
	}
	return summary;
};

export const groupMemberRow = (overrides: Record<string, unknown>) => ({
	image: null,
	position: null,
	publishDate: null,
	publishYear: null,
	state: "complete",
	restriction: null,
	positionTotal: null,
	progressPercent: null,
	schemaSlug: "fixture",
	productionStatus: null,
	isInMediaLibrary: false,
	translationStatus: { state: "idle", availability: "none" },
	populationStatus: { state: "succeeded", availability: "complete" },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
	...overrides,
});

export const groupMemberPageData = (input: {
	readonly nextCursor?: null | string;
	readonly members: readonly Record<string, unknown>[];
}) => ({
	data: {
		members: rowsResult(input.members, {
			limit: GROUP_MEMBER_PAGE_LIMIT,
			nextCursor: input.nextCursor ?? null,
			hasMore: (input.nextCursor ?? null) !== null,
		}),
	},
});
