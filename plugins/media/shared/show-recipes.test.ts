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

const EPISODE_EVENT_ROW = {
	text: null,
	rating: null,
	properties: {},
	seasonNumber: 1,
	timeSpent: null,
	isSpoiler: null,
	episodeNumber: 1,
	episodeRuntime: 66,
	entityId: "entity-1",
	id: "episode-review",
	sessionEntityId: null,
	progressPercent: null,
	episodeId: "episode-1",
	consumedOn: ["Jellyfin"],
	consumptionMinutes: null,
	episodeName: "The Arrest",
	eventSchemaSlug: "review",
	createdAt: "2024-02-01T10:00:00.000Z",
	occurredAt: "2024-02-01T09:00:00.000Z",
};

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
	episodeId: "episode-1",
	episodeName: "The Arrest",
	day: "2024-02-01T00:00:00.000Z",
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
const OVERVIEW_RECIPE = bindRecipe(showRecipes.overviewRecipe({ reference: { kind: "self" } }), {
	entityId: "show-1",
});

const SHOW_SUMMARY_ROW = {
	owned: false,
	id: "show-1",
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
	it("selects the complete show presentation from the saved-view row", () => {
		expect(showRecipes.presentationSource.fields.map(({ key }) => key)).toEqual([
			"id",
			"name",
			"schemaSlug",
			"restriction",
			"populationStatus",
			"translationStatus",
			"relatedPopulationStatus",
			"state",
			"image",
			"publishDate",
			"publishYear",
			"productionStatus",
			"airedEpisodes",
			"watchedEpisodes",
			"upcomingEpisodes",
			"inProgressEpisodes",
			"storedSeasons",
		]);
	});

	it("decodes stored show presentation progress and rejects malformed artwork", () => {
		const row = {
			id: "show-1",
			storedSeasons: 2,
			name: "Severance",
			publishYear: 2022,
			publishDate: null,
			airedEpisodes: 19,
			restriction: null,
			schemaSlug: "show",
			upcomingEpisodes: 0,
			watchedEpisodes: 11,
			state: "in_progress",
			inProgressEpisodes: 1,
			productionStatus: "Returning Series",
			image: { type: "s3", key: "severance-cover" },
			translationStatus: { state: "idle", availability: "none" },
			populationStatus: { state: "succeeded", availability: "complete" },
			relatedPopulationStatus: { state: "succeeded", availability: "complete" },
		};

		expect(showRecipes.presentationSource.decode(row)).toMatchObject({
			success: {
				id: "show-1",
				storedSeasons: 2,
				airedEpisodes: 19,
				upcomingEpisodes: 0,
				watchedEpisodes: 11,
				inProgressEpisodes: 1,
			},
		});
		expect(
			showRecipes.presentationSource.decode({ ...row, image: { url: 12, type: "ftp" } })._tag,
		).toBe("Failure");
	});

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

	it("decodes a show's episodes by external id with their external ids", () => {
		const recipe = bindRecipe(showOrderEpisodesRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
			externalIds: ["1048593"],
		});
		const episode = {
			runtime: 88,
			image: null,
			airingAt: null,
			seasonNumber: 1,
			id: "episode-11",
			name: "Serenity",
			episodeNumber: 11,
			description: null,
			state: "complete",
			restriction: null,
			externalId: "1048593",
			airingSourceUrl: null,
			publishDate: "2002-12-20",
			schemaSlug: "show-episode",
			translationStatus: { state: "idle", availability: "none" },
			populationStatus: { state: "succeeded", availability: "complete" },
			relatedPopulationStatus: { state: "succeeded", availability: "complete" },
		};

		expect(recipe.decode({ data: { episodes: showRows([episode]) } })).toMatchObject({
			success: [episode],
		});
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

		expect(Object.keys(recipe.document.queries)).toEqual(["coverage"]);
		expect(show.where).toMatchObject({
			type: "and",
			predicates: [
				{
					predicates: [
						{ right: { value: "show" } },
						{
							left: { field: "entitySchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
				{ right: { value: "show-1" } },
			],
		});
		expect(show.output.fields.map((field) => ("key" in field ? field.key : null))).toEqual([
			"episodeTotal",
			"watchedTotal",
			"upcomingTotal",
		]);
		const episodeTotal = show.output.fields[0];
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

	it("decodes group coverage and a missing show as no coverage", () => {
		const recipe = bindRecipe(showOrderGroupCoverageRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
			externalIds: ["1048593"],
		});
		const coverage = { watchedTotal: 3, episodeTotal: 14, upcomingTotal: 0 };

		expect(recipe.decode({ data: { coverage: showRows([coverage]) } })).toMatchObject({
			success: coverage,
		});
		expect(recipe.decode({ data: { coverage: showRows([]) } })).toMatchObject({ success: null });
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

	it("resumes a season's episodes from the cursor the previous page handed back", () => {
		const recipe = bindRecipe(showSeasonEpisodesRecipe({ reference: { kind: "self" } }), {
			limit: 12,
			after: "season-cursor",
			containerId: "season-id",
		});
		const episodes = recipe.document.queries["episodes"];
		if (episodes?.output.type !== "rows") {
			throw new Error("Expected an episode rows query");
		}

		expect(episodes.output.pagination).toEqual({ limit: 12, after: "season-cursor" });
	});

	it("selects the show summary alongside the requested entity schema", () => {
		const recipe = bindRecipe(showRecipes.summaryRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});
		const summary = recipe.document.queries["summary"];
		const requested = recipe.document.queries["requested"];
		if (summary?.output.type !== "rows" || requested?.output.type !== "rows") {
			throw new Error("Expected summary and requested rows queries");
		}

		expect(requested.output.fields.map((field) => ("key" in field ? field.key : null))).toEqual([
			"schemaSlug",
		]);
		expect(summary.output.fields.map((field) => ("key" in field ? field.key : null))).toEqual([
			"providerCheckedAt",
			"id",
			"name",
			"schemaSlug",
			"restriction",
			"populationStatus",
			"translationStatus",
			"relatedPopulationStatus",
			"providerName",
			"description",
			"image",
			"backdropPreviewImage",
			"firstPreviewImage",
			"secondPreviewImage",
			"imageCount",
			"isMonitored",
			"isInMediaLibrary",
			"isCustom",
			"owned",
			"publishDate",
			"publishYear",
			"providerRating",
			"productionStatus",
			"state",
			"totalEpisodes",
			"airedEpisodes",
			"watchedEpisodes",
			"upcomingEpisodes",
			"inProgressEpisodes",
			"ownedEpisodes",
			"originalLanguage",
			"watchProviders",
			"totalSeasons",
		]);
		expect(summary.output.include?.[0]).toMatchObject({ limit: 6, key: "collections" });
		const genres = summary.output.include?.find((include) => include.key === "genres");
		if (genres === undefined || !("fields" in genres)) {
			throw new Error("Expected the genres include");
		}
		expect(genres).toMatchObject({ limit: 100, key: "genres" });
		expect(genres.fields.map((field) => ("key" in field ? field.key : null))).toEqual([
			"id",
			"name",
		]);
		expect(JSON.stringify(genres.where)).toContain("show-to-genre");
		expect(summary.joins?.[0]).toMatchObject({ type: "left", table: { alias: "provider" } });
	});

	it("decodes a show summary with collections and asset locators", () => {
		const recipe = bindRecipe(showRecipes.summaryRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});

		expect(
			recipe.decode({
				data: {
					summary: showRows([SHOW_SUMMARY_ROW]),
					requested: showRows([{ schemaSlug: "show" }]),
				},
			}),
		).toMatchObject({
			success: {
				entitySchemaSlug: "show",
				summary: {
					owned: false,
					id: "show-1",
					nextUp: null,
					ownedEpisodes: 0,

					state: "complete",
					publishYear: 2025,
					isMonitored: true,
					originalLanguage: "en",
					isInMediaLibrary: true,
					providerName: TMDB_NAME,
					collections: { items: [{ name: "Completed", id: "collection-1" }] },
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
				},
			},
		});
	});

	it("decodes the summary's next up as the one episode its include returned", () => {
		const recipe = bindRecipe(showRecipes.summaryRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});
		const nextUp = {
			runtime: 58,
			image: null,
			airingAt: null,
			id: "episode-5",
			seasonNumber: 2,
			episodeNumber: 5,
			description: null,
			restriction: null,
			state: "untracked",
			name: "The Return",
			airingSourceUrl: null,
			publishDate: "2025-04-01",
			schemaSlug: "show-episode",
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

	it("decodes a missing show as an absent summary and absent schema", () => {
		const recipe = bindRecipe(showRecipes.summaryRecipe({ reference: { kind: "self" } }), {
			entityId: "missing",
		});

		expect(
			recipe.decode({ data: { summary: showRows([]), requested: showRows([]) } }),
		).toMatchObject({ success: { summary: null, entitySchemaSlug: null } });
	});

	it("decodes a non-show entity as an absent summary with its schema slug", () => {
		const recipe = bindRecipe(showRecipes.summaryRecipe({ reference: { kind: "self" } }), {
			entityId: "book-1",
		});

		expect(
			recipe.decode({
				data: { summary: showRows([]), requested: showRows([{ schemaSlug: "book" }]) },
			}),
		).toMatchObject({ success: { summary: null, entitySchemaSlug: "book" } });
	});

	it("decodes omitted optional show properties as null", () => {
		const recipe = bindRecipe(showRecipes.summaryRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});

		expect(
			recipe.decode({
				data: {
					requested: showRows([{ schemaSlug: "show" }]),
					summary: showRows([
						{
							...SHOW_SUMMARY_ROW,
							...artworkSummaryFixture([]),
							publishYear: null,
							description: null,
							publishDate: null,
							providerName: null,
							totalSeasons: null,
							totalEpisodes: null,
							providerRating: null,
							watchProviders: null,
							originalLanguage: null,
							productionStatus: null,
							providerCheckedAt: null,
							genres: { items: [], pageInfo: { limit: 100, hasMore: false } },
						},
					]),
				},
			}),
		).toMatchObject({
			success: {
				summary: {
					image: null,
					publishYear: null,
					providerName: null,
					watchProviders: null,
					originalLanguage: null,
					genres: { items: [], pageInfo: { limit: 100, hasMore: false } },
				},
			},
		});
	});

	it("decodes each country's watch providers, offer kinds and link", () => {
		const recipe = bindRecipe(showRecipes.summaryRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});

		expect(
			recipe.decode({
				data: {
					summary: showRows([SHOW_SUMMARY_ROW]),
					requested: showRows([{ schemaSlug: "show" }]),
				},
			}),
		).toMatchObject({
			success: {
				summary: {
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
				},
			},
		});
	});

	it("rejects a watch provider offer kind outside the media contract", () => {
		const recipe = bindRecipe(showRecipes.summaryRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});

		expect(
			recipe.decode({
				data: {
					requested: showRows([{ schemaSlug: "show" }]),
					summary: showRows([
						{
							...SHOW_SUMMARY_ROW,
							watchProviders: [
								{
									link: null,
									country: "US",
									providers: [{ image: null, name: "Netflix", offers: ["preorder"] }],
								},
							],
						},
					]),
				},
			})._tag,
		).toBe("Failure");
	});

	it("rejects a show summary whose lifecycle state is not a media state", () => {
		const recipe = bindRecipe(showRecipes.summaryRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});

		expect(
			recipe.decode({
				data: {
					requested: showRows([{ schemaSlug: "show" }]),
					summary: showRows([{ ...SHOW_SUMMARY_ROW, state: "watching" }]),
				},
			})._tag,
		).toBe("Failure");
	});

	it("rejects a show summary whose image locators are malformed", () => {
		const recipe = bindRecipe(showRecipes.summaryRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});

		expect(
			recipe.decode({
				data: {
					requested: showRows([{ schemaSlug: "show" }]),
					summary: showRows([{ ...SHOW_SUMMARY_ROW, image: { url: 12, type: "ftp" } }]),
				},
			})._tag,
		).toBe("Failure");
	});

	it("rejects a show summary whose image purpose is outside the media contract", () => {
		const recipe = bindRecipe(showRecipes.summaryRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});

		expect(
			recipe.decode({
				data: {
					requested: showRows([{ schemaSlug: "show" }]),
					summary: showRows([
						{
							...SHOW_SUMMARY_ROW,
							image: { type: "remote", purpose: "poster", url: "https://images.test/a.jpg" },
						},
					]),
				},
			})._tag,
		).toBe("Failure");
	});

	it.each([
		{ type: "s3", key: "untagged-image" },
		{ type: "local", key: "untagged-image" },
		{ type: "remote", url: "https://images.test/untagged.jpg" },
	])("rejects a show summary whose $type image has no purpose", (image) => {
		const recipe = bindRecipe(showRecipes.summaryRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});

		expect(
			recipe.decode({
				data: {
					requested: showRows([{ schemaSlug: "show" }]),
					summary: showRows([{ ...SHOW_SUMMARY_ROW, image }]),
				},
			})._tag,
		).toBe("Failure");
	});

	it("reads provider artwork with a filter and retains authored images", () => {
		const recipe = bindRecipe(mediaGalleryRecipe({ reference: { kind: "self" } }), {
			purpose: "logo",
			entityId: "show-1",
		});
		const logo = { type: "remote", purpose: "logo", url: "https://images.test/logo.svg" };
		const cover = { type: "local", purpose: "cover", key: "user-cover" };
		const counts = [{ count: 1, purpose: "logo" }];
		expect(
			recipe.decode({
				data: {
					images: showRows([{ image: logo }]),
					authored: showRows([{ images: [cover] }]),
					counts: { ...showRows(counts), type: "aggregate" },
				},
			}),
		).toMatchObject({ success: { counts, authored: [cover], items: [{ image: logo }] } });
	});

	it("reads show credits from the relationship side that points at the show", () => {
		const recipe = bindRecipe(showRecipes.overviewRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});
		const people = recipe.document.queries["people"];
		const companies = recipe.document.queries["companies"];
		if (people?.output.type !== "rows" || companies?.output.type !== "rows") {
			throw new Error("Expected people and companies rows queries");
		}

		expect(people.from).toMatchObject({ table: "relationship", alias: "personRelationship" });
		expect(people.joins?.[0]).toMatchObject({
			type: "inner",
			table: { alias: "person" },
			on: {
				right: { field: "id", tableAlias: "person" },
				left: { field: "sourceEntityId", tableAlias: "personRelationship" },
			},
		});
		expect(people.where).toMatchObject({
			type: "and",
			predicates: [
				{
					predicates: [
						{ right: { type: "literal", value: "person" } },
						{
							left: { field: "entitySchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
				{ type: "isNull", expr: { field: "restriction", tableAlias: "person" } },
				{
					right: { type: "literal", value: "show-1" },
					left: { field: "targetEntityId", tableAlias: "personRelationship" },
				},
				{
					predicates: [
						{ right: { type: "literal", value: "person-to-show" } },
						{
							left: { field: "relationshipSchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
			],
		});
		expect(companies.where).toMatchObject({
			type: "and",
			predicates: [
				{
					predicates: [
						{ right: { type: "literal", value: "company" } },
						{
							left: { field: "entitySchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
				{ type: "isNull", expr: { field: "restriction", tableAlias: "company" } },
				{
					right: { type: "literal", value: "show-1" },
					left: { field: "targetEntityId", tableAlias: "companyRelationship" },
				},
				{
					predicates: [
						{ right: { type: "literal", value: "company-to-show" } },
						{
							left: { field: "relationshipSchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
			],
		});
		expect(people.output.pagination).toMatchObject({ limit: 12 });
		expect(companies.output.pagination).toMatchObject({ limit: 6 });
		expect(people.output.fields.map((field) => ("key" in field ? field.key : null))).toEqual([
			"id",
			"name",
			"image",
			"order",
			"roles",
			"roleCodes",
			"populationStatus",
			"translationStatus",
			"relatedPopulationStatus",
			"isInMediaLibrary",
			"character",
			"isGuest",
			"isUncredited",
			"creditKinds",
			"departments",
		]);
		expect(companies.output.fields.map((field) => ("key" in field ? field.key : null))).toEqual([
			"id",
			"name",
			"image",
			"order",
			"roles",
			"roleCodes",
			"populationStatus",
			"translationStatus",
			"relatedPopulationStatus",
			"isInMediaLibrary",
		]);
	});

	it("orders credits by relationship order before a stable name tiebreaker", () => {
		const recipe = bindRecipe(showRecipes.overviewRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});
		const people = recipe.document.queries["people"];
		if (people?.output.type !== "rows") {
			throw new Error("Expected people rows query");
		}

		expect(people.output.orderBy).toMatchObject([
			{
				direction: "asc",
				expr: { type: "cast", target: "number", expr: { path: ["order"], type: "jsonPath" } },
			},
			{ direction: "asc", expr: { field: "name", tableAlias: "person" } },
			{ direction: "asc", expr: { field: "id", tableAlias: "person" } },
		]);
	});

	it("reads recommendations from the outgoing suggestion side of the show", () => {
		const recipe = bindRecipe(showRecipes.overviewRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});
		const recommendations = recipe.document.queries["recommendations"];
		if (recommendations?.output.type !== "rows") {
			throw new Error("Expected recommendations rows query");
		}
		expect(recommendations.output.pagination).toMatchObject({ limit: 12 });
		expect(recommendations.where).toMatchObject({
			type: "and",
			predicates: [
				{
					predicates: [
						{ right: { value: "show", type: "literal" } },
						{
							left: { field: "entitySchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
				{ type: "isNull", expr: { field: "restriction", tableAlias: "suggested" } },
				{
					right: { type: "literal", value: "show-1" },
					left: { field: "sourceEntityId", tableAlias: "suggestionRelationship" },
				},
				{
					predicates: [
						{ right: { type: "literal", value: "media-suggestion" } },
						{
							left: { field: "relationshipSchemaPluginId" },
							right: { type: "pluginId", reference: { kind: "self" } },
						},
					],
				},
			],
		});
		expect(recommendations.output.orderBy).toMatchObject([
			{ direction: "asc", expr: { field: "name", tableAlias: "suggested" } },
		]);
		expect(
			recommendations.output.fields.map((field) => ("key" in field ? field.key : null)),
		).toEqual([
			"id",
			"name",
			"image",
			"populationStatus",
			"translationStatus",
			"relatedPopulationStatus",
			"isInMediaLibrary",
		]);
	});

	it("decodes show credits, companies and recommendations with their locators", () => {
		expect(
			OVERVIEW_RECIPE.decode({
				data: {
					recommendations: showRows([
						{
							id: "show-2",
							name: "Bad Girls",
							isInMediaLibrary: false,
							image: { type: "local", key: "bad-girls-cover" },
							translationStatus: { state: "idle", availability: "none" },
							populationStatus: { state: "succeeded", availability: "complete" },
							relatedPopulationStatus: { state: "succeeded", availability: "complete" },
						},
					]),
					companies: showRows([
						{
							order: 1,
							roles: [],
							id: "company-1",
							name: "Warp Films",
							isInMediaLibrary: false,
							roleCodes: ["production_company"],
							image: { type: "s3", key: "warp-logo" },
							translationStatus: { state: "idle", availability: "none" },
							populationStatus: { state: "succeeded", availability: "complete" },
							relatedPopulationStatus: { state: "succeeded", availability: "complete" },
						},
					]),
					people: showRows([
						{
							order: 1,
							roles: [],
							isGuest: null,
							id: "person-1",
							name: "Jack Thorne",
							isUncredited: false,
							character: "Narrator",
							creditKinds: ["crew"],
							roleCodes: ["creator"],
							isInMediaLibrary: false,
							departments: ["Writing"],
							translationStatus: { state: "idle", availability: "none" },
							image: { type: "remote", url: "https://images.test/jack.jpg" },
							populationStatus: { state: "succeeded", availability: "complete" },
							relatedPopulationStatus: { state: "succeeded", availability: "complete" },
						},
					]),
				},
			}),
		).toMatchObject({
			success: {
				recommendations: {
					items: [
						{ id: "show-2", name: "Bad Girls", image: { type: "local", key: "bad-girls-cover" } },
					],
				},
				companies: {
					items: [
						{
							order: 1,
							roles: [],
							id: "company-1",
							name: "Warp Films",
							roleCodes: ["production_company"],
							image: { type: "s3", key: "warp-logo" },
						},
					],
				},
				people: {
					items: [
						{
							order: 1,
							roles: [],
							id: "person-1",
							name: "Jack Thorne",
							character: "Narrator",
							roleCodes: ["creator"],
							image: { type: "remote", url: "https://images.test/jack.jpg" },
						},
					],
				},
			},
		});
	});

	it("decodes credits that omit order, roles, character and images", () => {
		expect(
			OVERVIEW_RECIPE.decode({
				data: {
					companies: showRows([]),
					recommendations: showRows([
						{
							image: null,
							id: "show-2",
							name: "Bad Girls",
							isInMediaLibrary: false,
							translationStatus: { state: "idle", availability: "none" },
							populationStatus: { state: "succeeded", availability: "complete" },
							relatedPopulationStatus: { state: "succeeded", availability: "complete" },
						},
					]),
					people: showRows([
						{
							order: null,
							roles: null,
							image: null,
							isGuest: null,
							id: "person-1",
							roleCodes: null,
							character: null,
							creditKinds: null,
							departments: null,
							isUncredited: null,
							name: "Jo Johnson",
							isInMediaLibrary: false,
							translationStatus: { state: "idle", availability: "none" },
							populationStatus: { state: "succeeded", availability: "complete" },
							relatedPopulationStatus: { state: "succeeded", availability: "complete" },
						},
					]),
				},
			}),
		).toMatchObject({
			success: {
				recommendations: { items: [{ image: null }] },
				people: {
					items: [
						{
							order: null,
							roles: null,
							image: null,
							roleCodes: null,
							character: null,
							name: "Jo Johnson",
						},
					],
				},
			},
		});
	});

	it("decodes an entity with no credits or recommendations as empty sections", () => {
		expect(
			OVERVIEW_RECIPE.decode({
				data: { people: showRows([]), companies: showRows([]), recommendations: showRows([]) },
			}),
		).toMatchObject({
			success: { people: { items: [] }, companies: { items: [] }, recommendations: { items: [] } },
		});
	});

	it("rejects show credits whose image locators are malformed", () => {
		expect(
			OVERVIEW_RECIPE.decode({
				data: {
					companies: showRows([]),
					recommendations: showRows([]),
					people: showRows([
						{
							order: 1,
							roles: null,
							id: "person-1",
							roleCodes: null,
							character: null,
							name: "Jack Thorne",
							image: { url: 12, type: "ftp" },
						},
					]),
				},
			})._tag,
		).toBe("Failure");
	});

	it("builds show activity from parent, episode and progress queries with caller-owned limits", () => {
		const parentEvents = ACTIVITY_RECIPE.document.queries["parentEvents"];
		const episodeEvents = ACTIVITY_RECIPE.document.queries["episodeEvents"];
		const episodeProgress = ACTIVITY_RECIPE.document.queries["episodeProgress"];
		if (
			parentEvents?.output.type !== "rows" ||
			episodeEvents?.output.type !== "rows" ||
			episodeProgress?.output.type !== "rows"
		) {
			throw new Error("Expected parent, episode and progress rows queries");
		}

		expect(parentEvents.joins).toBeUndefined();
		expect(parentEvents.output.pagination).toMatchObject({ limit: 60 });
		expect(episodeEvents.output.pagination).toMatchObject({ limit: 100 });
		expect(episodeProgress.output.pagination).toMatchObject({ limit: 100 });
		expect(parentEvents.output.fields.map((field) => ("key" in field ? field.key : null))).toEqual([
			"id",
			"entityId",
			"occurredAt",
			"sessionEntityId",
			"properties",
			"createdAt",
			"text",
			"rating",
			"isSpoiler",
			"consumedOn",
			"timeSpent",
			"startedOn",
			"dateUnknown",
			"eventSchemaSlug",
		]);
		expect(episodeEvents.output.fields.map((field) => ("key" in field ? field.key : null))).toEqual(
			[
				"id",
				"entityId",
				"occurredAt",
				"sessionEntityId",
				"properties",
				"createdAt",
				"text",
				"rating",
				"isSpoiler",
				"consumedOn",
				"timeSpent",
				"episodeId",
				"episodeName",
				"episodeNumber",
				"episodeRuntime",
				"seasonNumber",
				"progressPercent",
				"eventSchemaSlug",
				"consumptionMinutes",
			],
		);
		expect(
			episodeProgress.output.fields.map((field) => ("key" in field ? field.key : null)),
		).toEqual(["episodeId", "episodeName", "episodeNumber", "episodeRuntime", "seasonNumber"]);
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

	it("reaches episode activity through season relationships instead of the event session", () => {
		const episodeEvents = ACTIVITY_RECIPE.document.queries["episodeEvents"];
		if (episodeEvents?.output.type !== "rows" || episodeEvents.where?.type !== "and") {
			throw new Error("Expected filtered episode event rows query");
		}
		const membership = episodeEvents.where.predicates.find(
			(predicate) => predicate.type === "exists",
		);
		if (membership?.type !== "exists") {
			throw new Error("Expected an episode membership existence predicate");
		}

		expect(JSON.stringify(episodeEvents.where)).not.toContain("sessionEntityId");
		expect(JSON.stringify(membership)).not.toContain("seasonNumber");
		expect(membership.query.from).toMatchObject({ table: "relationship" });
		expect(
			membership.query.joins?.map((join) =>
				join.type === "jsonElements" ? null : join.table.table,
			),
		).toEqual(["entity", "relationship"]);
		expect(JSON.stringify(membership)).toContain("show-to-show-season");
		expect(JSON.stringify(membership)).toContain("show-season-to-show-episode");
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

	it("counts a season's episodes independently of the events that were fetched", () => {
		expect(
			decodeActivity({
				episodeEvents: [EPISODE_EVENT_ROW],
				coverage: [
					{ ...SEASON_ROW, id: "season-0", seasonNumber: 0, episodeTotal: 2 },
					{ ...SEASON_ROW, id: "season-1", seasonNumber: 1, episodeTotal: 6 },
				],
			}),
		).toMatchObject({
			success: {
				coverage: [
					{ seasonNumber: 0, episodeTotal: 2 },
					{ seasonNumber: 1, episodeTotal: 6 },
				],
			},
		});
	});
});
