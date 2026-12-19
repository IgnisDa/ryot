import { Result } from "@ryot-io/plugin-kit/effect";
import type { SelectedRowsSource } from "@ryot-io/plugin-kit/ryotql";
import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import type { MediaEntityRecipe as ImportedMediaEntityRecipe } from "../../../client/media/detail-queries";
import { creatorActivityData } from "../creator/activity-fixture";
import { rowsResult } from "../query-result-fixture";
import { servedProviderName } from "../served-names";
import { artworkSummaryFixture, decodeMediaSummaryResult } from "../summary-fixture";
import { creditGroupFixtureRecipes, groupFixtureRecipes } from "./recipes";

const GROUP_MEMBER_PAGE_LIMIT = 20;

export const groupSummaryRow = {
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

export const decodeGroupSummaryOf = <Summary>(
	recipes: {
		readonly summaryRecipe: ImportedMediaEntityRecipe<{
			readonly summary: null | Summary;
			readonly entitySchemaSlug: null | string;
		}>;
	},
	overrides: Record<string, unknown> = {},
) => {
	const { summary } = decodeMediaSummaryResult(
		bindRecipe(recipes.summaryRecipe({ reference: { kind: "self" } }), { entityId: "group-1" }),
		{ requested: [{ schemaSlug: "movie-group" }], summary: [{ ...groupSummaryRow, ...overrides }] },
	);
	if (summary === null) {
		throw new Error("Expected a decoded group summary");
	}
	return summary;
};

export const decodeGroupSummary = (overrides: Record<string, unknown> = {}) =>
	decodeGroupSummaryOf(groupFixtureRecipes, overrides);

export const groupMemberRow = (overrides: Record<string, unknown>) => ({
	image: null,
	publishDate: null,
	publishYear: null,
	state: "complete",
	restriction: null,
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

const creditRows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(items, { limit: 12, hasMore: false, nextCursor: null });

const groupArtistCreditRow = {
	order: 1,
	roles: [],
	id: "person-1",
	name: "Nina Simone",
	roleCodes: ["artist"],
	isInMediaLibrary: false,
	image: { type: "s3", key: "nina", purpose: "profile" },
	translationStatus: { state: "idle", availability: "none" },
	populationStatus: { state: "succeeded", availability: "complete" },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
};

const groupLabelCreditRow = {
	order: 1,
	name: "Verve",
	id: "company-1",
	roleCodes: null,
	roles: ["Label"],
	isInMediaLibrary: false,
	image: { type: "s3", key: "verve", purpose: "logo" },
	translationStatus: { state: "idle", availability: "none" },
	populationStatus: { state: "succeeded", availability: "complete" },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
};

export const decodeCreditGroupOverviewOf = <Overview>(recipes: {
	readonly overviewRecipe: ImportedMediaEntityRecipe<Overview>;
}) =>
	Result.getOrThrow(
		bindRecipe(recipes.overviewRecipe({ reference: { kind: "self" } }), {
			entityId: "group-1",
		}).decode({
			data: {
				people: creditRows([groupArtistCreditRow]),
				companies: creditRows([groupLabelCreditRow]),
			},
		}),
	);

export const decodeCreditGroupOverview = () =>
	decodeCreditGroupOverviewOf(creditGroupFixtureRecipes);

export const decodeGroupPresentation = <Presentation>(
	recipes: { readonly presentationSource: SelectedRowsSource<Presentation> },
	row: Record<string, unknown>,
) => {
	const decoded = Result.getOrThrow(
		recipes.presentationSource.decode({ ...groupSummaryRow, image: null, ...row }),
	);
	return { ...decoded, batchAssets: [] };
};

export const decodeGroupActivity = (input: Parameters<typeof creatorActivityData>[0] = {}) =>
	Result.getOrThrow(
		bindRecipe(groupFixtureRecipes.activityRecipe({ reference: { kind: "self" } }), {
			entityId: "group-1",
		}).decode({ data: creatorActivityData(input) }),
	);
