import { describe, expect, it } from "bun:test";

import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";

import { artworkSummaryFixture } from "../tests/client/summary-fixture";
import { mediaGalleryRecipe } from "./artwork-recipes";
import {
	showOrderEpisodesRecipe,
	showOrderGroupCoverageRecipe,
	showRecipes,
	showSeasonEpisodesRecipe,
	showSeasonsRecipe,
} from "./show-recipes";

const TMDB_NAME = { namespace: "media-owner", key: "provider.tmdb.name" };

const showRows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(items, { limit: 1, hasMore: false, nextCursor: null });
const ACTIVITY_RECIPE = bindRecipe(showRecipes.activityRecipe({ reference: { kind: "self" } }), {
	entityId: "show-1",
});

const activityRows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(items, { limit: 100, hasMore: false, nextCursor: null });

const progressRows = (items: readonly Record<string, unknown>[]) =>
	activityRows(
		items.map(({ id, createdAt, occurredAt, consumedOn, progressPercent, ...episode }) => ({
			...episode,
			milestone: {
				pageInfo: { limit: 1, hasMore: false },
				items: [
					{
						id,
						createdAt,
						occurredAt,
						consumedOn,
						properties: {},
						progressPercent,
						sessionEntityId: null,
						consumptionMinutes: null,
						entityId: "episode-entity",
					},
				],
			},
		})),
	);

const EPISODE_PROGRESS_ROW = {
	seasonNumber: 0,
	consumedOn: null,
	episodeNumber: 3,
	progressPercent: 40,
	episodeRuntime: null,
	id: "special-progress",
	episodeId: "special-3",
	episodeName: "Behind the scenes",
	createdAt: "2024-02-03T10:00:00.000Z",
	occurredAt: "2024-02-03T09:00:00.000Z",
};

const WATCH_DAY_ROW = {
	missing: 0,
	minutes: 45,
	runtime: 31,
	seasonNumber: 1,
	episodeNumber: 1,
	day: "2024-02-01",
	episodeId: "episode-1",
	episodeName: "The Arrest",
	lastWatchedAt: "2024-02-01T20:00:00.000Z",
};

const aggregateRows = (items: readonly Record<string, unknown>[]) => ({
	items,
	type: "aggregate" as const,
	pageInfo: { limit: 500, hasMore: false, nextCursor: null },
});

const SEASON_ROW = {
	id: "season-1",
	seasonNumber: 1,
	episodeTotal: 4,
	watchedTotal: 1,
	upcomingTotal: 0,
};

const decodeActivity = (
	input: {
		readonly watchCount?: number;
		readonly coverage?: readonly Record<string, unknown>[];
		readonly watchDays?: readonly Record<string, unknown>[];
		readonly parentEvents?: readonly Record<string, unknown>[];
		readonly episodeEvents?: readonly Record<string, unknown>[];
		readonly episodeProgress?: readonly Record<string, unknown>[];
		readonly collectionEvents?: readonly Record<string, unknown>[];
	} = {},
) =>
	ACTIVITY_RECIPE.decode({
		data: {
			seasonEvents: activityRows([]),
			watchDayReviews: activityRows([]),
			watchDaySources: aggregateRows([]),
			parentEvents: activityRows(input.parentEvents ?? []),
			coverage: activityRows(input.coverage ?? [SEASON_ROW]),
			episodeEvents: activityRows(input.episodeEvents ?? []),
			episodeProgress: progressRows(input.episodeProgress ?? []),
			watchDays: aggregateRows(input.watchDays ?? [WATCH_DAY_ROW]),
			collectionEvents: activityRows(input.collectionEvents ?? []),
			totals: activityRows([
				{
					episodeTotal: 0,
					watchedTotal: 0,
					upcomingTotal: 0,
					consumedAmount: 66,
					historyEventCount: 0,
					unknownAmountCount: 0,
					consumptionProcessing: "ready",
					completionCount: input.watchCount ?? 0,
				},
			]),
		},
	});

const SHOW_SUMMARY_ROW = {
	owned: false,
	id: "show-1",
	userRating: null,
	ownedEpisodes: 0,

	totalSeasons: 1,
	isCustom: false,
	totalEpisodes: 4,
	airedEpisodes: 4,
	isMonitored: true,
	publishYear: 2025,
	state: "complete",
	restriction: null,
	watchedEpisodes: 1,
	schemaSlug: "show",
	upcomingEpisodes: 0,
	name: "Adolescence",
	inProgressEpisodes: 0,
	providerRating: 78.25,
	originalLanguage: "en",
	isInMediaLibrary: true,
	providerName: TMDB_NAME,
	providerCheckedAt: null,
	productionStatus: "Ended",
	publishDate: "2025-03-13",
	description: "A synopsis.",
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
describe("media show query recipes", () => {
	it("pages seasons without nested episodes and selects aggregate metadata separately", () => {
		const recipe = bindRecipe(
			showSeasonsRecipe({ reference: { kind: "self" } }),
			{ entityId: "show-id" },
			undefined,
			{ pages: { seasons: { limit: 4, after: "seasons-page-2" } } },
		);
		const show = recipe.document.queries["show"];
		if (show?.output.type !== "rows") {
			throw new Error("Expected show rows query");
		}
		const seasons = recipe.document.queries["seasons"];
		if (seasons?.output.type !== "rows") {
			throw new Error("Expected paged seasons");
		}

		expect(show.where).toMatchObject({ type: "and" });
		expect(show.output.fields.map((field) => ("key" in field ? field.key : null))).toEqual([
			"id",
			"name",
			"schemaSlug",
			"restriction",
			"populationStatus",
			"translationStatus",
			"relatedPopulationStatus",
			"seasonTotal",
			"lastSeasonNumber",
			"episodeOrders",
		]);
		expect(show.output.include).toBeUndefined();
		expect(JSON.stringify(show.output.fields)).toContain('"function":"count"');
		expect(JSON.stringify(show.output.fields)).toContain('"function":"maximum"');
		expect(seasons.output.pagination).toEqual({ limit: 4, after: "seasons-page-2" });
		expect(seasons.output.include).toBeUndefined();
		expect(seasons.output.fields.map((field) => ("key" in field ? field.key : null))).toEqual([
			"id",
			"name",
			"schemaSlug",
			"restriction",
			"populationStatus",
			"translationStatus",
			"relatedPopulationStatus",
			"assetStatus",
			"seasonNumber",
			"image",
			"releaseDate",
			"description",
			"episodeTotal",
			"watchedTotal",
			"upcomingTotal",
		]);
	});

	it("decodes a show's stored episode orders and treats a show without any as having none", () => {
		const recipe = bindRecipe(showSeasonsRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});
		const episodeOrders = [
			{
				type: "dvd",
				name: "DVD Order",
				description: null,
				externalId: "dvd-order",
				groups: [{ order: 1, name: "Disc 1", episodeExternalIds: ["1048593", "1048594"] }],
			},
		];
		const decode = (orders: unknown) =>
			recipe.decode({
				data: {
					seasons: rowsResult([], { limit: 4, hasMore: false, nextCursor: null }),
					show: showRows([
						{
							id: "show-1",
							seasonTotal: 0,
							name: "Firefly",
							restriction: null,
							schemaSlug: "show",
							episodeOrders: orders,
							lastSeasonNumber: null,
							translationStatus: { state: "idle", availability: "none" },
							populationStatus: { state: "succeeded", availability: "complete" },
							relatedPopulationStatus: { state: "succeeded", availability: "complete" },
						},
					]),
				},
			});

		expect(decode(episodeOrders)).toMatchObject({ success: { episodeOrders } });
		expect(decode(null)).toMatchObject({ success: { episodeOrders: [] } });
		expect(decode([{ ...episodeOrders[0], type: "broadcast" }])._tag).toBe("Failure");
	});

	it("selects a show's episodes by external id with the season episode fields", () => {
		const recipe = bindRecipe(showOrderEpisodesRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
			externalIds: ["1048594", "1048593"],
		});
		const episodes = recipe.document.queries["episodes"];
		if (episodes?.output.type !== "rows" || episodes.where?.type !== "and") {
			throw new Error("Expected a filtered episode rows query");
		}
		const seasonEpisodes = bindRecipe(showSeasonEpisodesRecipe({ reference: { kind: "self" } }), {
			limit: 12,
			containerId: "season-id",
		}).document.queries["episodes"];
		if (seasonEpisodes?.output.type !== "rows") {
			throw new Error("Expected a season episode rows query");
		}

		expect(Object.keys(recipe.document.queries)).toEqual(["episodes"]);
		expect(episodes.output.pagination).toEqual({ limit: 100 });
		expect(episodes.where.predicates[1]).toMatchObject({ type: "exists" });
		expect(JSON.stringify(episodes.where.predicates[1])).toContain('"show-1"');
		expect(episodes.where.predicates[2]).toMatchObject({
			type: "in",
			expr: { field: "externalId" },
			values: [{ value: "1048594" }, { value: "1048593" }],
		});
		expect(episodes.output.fields.map((field) => ("key" in field ? field.key : null))).toEqual([
			...seasonEpisodes.output.fields.map((field) => ("key" in field ? field.key : null)),
			"externalId",
		]);
	});

	it("counts coverage over the show's episodes with the requested external ids", () => {
		const recipe = bindRecipe(showOrderGroupCoverageRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
			externalIds: ["1048594", "1048593"],
		});
		const show = recipe.document.queries["coverage"];
		if (show?.output.type !== "rows") {
			throw new Error("Expected a show rows query");
		}

		const episodeTotal = show.output.fields.find(
			(field) => "key" in field && field.key === "episodeTotal",
		);
		if (
			!episodeTotal ||
			!("expr" in episodeTotal) ||
			episodeTotal.expr.type !== "aggregate" ||
			episodeTotal.expr.query.where?.type !== "and"
		) {
			throw new Error("Expected a filtered episode count");
		}

		expect(episodeTotal.expr.query.where.predicates[0]).toMatchObject({
			predicates: [
				{
					predicates: [
						{ right: { value: "show-episode" } },
						{
							left: { field: "entitySchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
				{ type: "exists" },
				{
					type: "in",
					expr: { field: "externalId" },
					values: [{ value: "1048594" }, { value: "1048593" }],
				},
			],
		});
	});

	it("pages a season's episodes ascending as a top-level row query", () => {
		const recipe = bindRecipe(showSeasonEpisodesRecipe({ reference: { kind: "self" } }), {
			limit: 12,
			containerId: "season-id",
		});
		const episodes = recipe.document.queries["episodes"];
		if (episodes?.output.type !== "rows" || episodes.where?.type !== "and") {
			throw new Error("Expected a filtered episode rows query");
		}

		expect(Object.keys(recipe.document.queries)).toEqual(["episodes"]);
		expect(episodes.output.pagination).toEqual({ limit: 12 });
		expect(episodes.output.orderBy.map(({ direction }) => direction)).toEqual(["asc", "asc"]);
		expect(episodes.where.predicates[2]).toMatchObject({
			type: "comparison",
			right: { type: "literal", value: "season-id" },
		});
		expect(episodes.where.predicates[3]).toMatchObject({
			predicates: [
				{ right: { type: "literal", value: "show-season-to-show-episode" } },
				{
					left: { field: "relationshipSchemaPluginId" },
					right: { type: "pluginId", reference: { kind: "self" } },
				},
			],
		});
		expect(episodes.output.fields.map((field) => ("key" in field ? field.key : null))).toEqual([
			"id",
			"name",
			"schemaSlug",
			"restriction",
			"populationStatus",
			"translationStatus",
			"relatedPopulationStatus",
			"image",
			"assetStatus",
			"position",
			"progressPercent",
			"episodeNumber",
			"runtime",
			"airingAt",
			"publishDate",
			"description",
			"state",
			"airingSourceUrl",
			"seasonNumber",
		]);
	});

	it("decodes the summary's next up as the one episode its include returned", () => {
		const recipe = bindRecipe(showRecipes.summaryRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});
		const nextUp = {
			runtime: 58,
			image: null,
			position: null,
			airingAt: null,
			id: "episode-5",
			seasonNumber: 2,
			episodeNumber: 5,
			description: null,
			restriction: null,
			state: "untracked",
			name: "The Return",
			progressPercent: null,
			airingSourceUrl: null,
			publishDate: "2025-04-01",
			schemaSlug: "show-episode",
			assetStatus: { state: "idle", availability: "none" },
			translationStatus: { state: "idle", availability: "none" },
			populationStatus: { state: "succeeded", availability: "complete" },
			relatedPopulationStatus: { state: "succeeded", availability: "complete" },
		};

		expect(
			recipe.decode({
				data: {
					requested: showRows([{ schemaSlug: "show" }]),
					summary: showRows([
						{
							...SHOW_SUMMARY_ROW,
							nextUp: { items: [nextUp], pageInfo: { limit: 1, hasMore: false } },
						},
					]),
				},
			}),
		).toMatchObject({ success: { summary: { nextUp } } });
	});

	it("reads provider artwork with a filter and retains authored images", () => {
		const recipe = bindRecipe(mediaGalleryRecipe({ reference: { kind: "self" } }), {
			purpose: "logo",
			entityId: "show-1",
		});
		const logo = { type: "remote", purpose: "logo", url: "https://images.test/logo.svg" };
		const cover = { type: "local", purpose: "cover", key: "user-cover" };
		const counts = [{ count: 1, purpose: "logo" }];
		const assetStatus = { state: "running", availability: "partial" };
		expect(
			recipe.decode({
				data: {
					images: showRows([{ image: logo }]),
					counts: { ...showRows(counts), type: "aggregate" },
					subject: showRows([{ assetStatus, images: [cover] }]),
				},
			}),
		).toMatchObject({
			success: { counts, assetStatus, authored: [cover], items: [{ image: logo }] },
		});
	});

	it("counts every season's episodes for coverage, specials included", () => {
		const seasons = ACTIVITY_RECIPE.document.queries["coverage"];
		if (seasons?.output.type !== "rows" || seasons.where?.type !== "and") {
			throw new Error("Expected filtered season rows query");
		}
		expect(seasons.output.pagination).toMatchObject({ limit: 100 });
		expect(seasons.output.fields.map((field) => ("key" in field ? field.key : null))).toEqual([
			"id",
			"seasonNumber",
			"episodeTotal",
			"watchedTotal",
			"upcomingTotal",
		]);
		expect(seasons.where.predicates[1]).toMatchObject({
			type: "comparison",
			right: { type: "literal", value: "show-1" },
			left: { field: "sourceEntityId", tableAlias: "coverageShowSeason" },
		});
		expect(
			seasons.where.predicates.some(
				(predicate) => predicate.type === "comparison" && predicate.operator === "gt",
			),
		).toBe(false);
	});

	it("decodes special-episode progress with its season and episode identity", () => {
		expect(decodeActivity({ episodeProgress: [EPISODE_PROGRESS_ROW] })).toMatchObject({
			success: {
				events: [
					{
						progressPercent: 40,
						eventSchemaSlug: "progress",
						episode: {
							runtime: null,
							id: "special-3",
							seasonNumber: 0,
							episodeNumber: 3,
							name: "Behind the scenes",
						},
					},
				],
			},
		});
	});
});
