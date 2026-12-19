import { describe, expect, it } from "bun:test";

import { literal } from "@ryot-io/plugin-kit/ryotql";
import { TimeZone } from "@ryot-io/plugin-kit/schema";
import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";

import {
	episodicParentCoverageQuery,
	episodicWatchDaysQuery,
	mediaEpisodicRecipes,
} from "./episodic-recipes";
import { podcastEpisodicKindConfig, showEpisodicKindConfig } from "./lifecycle-expressions";

const fixtureRecipes = mediaEpisodicRecipes({
	slug: "podcast",
	alias: "fixture",
	orderProperties: [],
	summaryFields: () => ({}),
	episodeFields: () => ({}),
	presentationFields: () => ({}),
	extraOverviewQueries: () => ({}),
	config: podcastEpisodicKindConfig,
	activityEpisode: (row) => ({
		id: row.episodeId,
		name: row.episodeName,
		runtime: row.episodeRuntime,
		episodeNumber: row.episodeNumber,
	}),
	coverageQuery: episodicParentCoverageQuery({
		slug: "podcast",
		alias: "fixture",
		episodeSchemaSlug: "podcast-episode",
		relationshipSlug: "podcast-to-podcast-episode",
	}),
});

const nestedRecipes = mediaEpisodicRecipes({
	slug: "show",
	alias: "nested",
	summaryFields: () => ({}),
	episodeFields: () => ({}),
	presentationFields: () => ({}),
	config: showEpisodicKindConfig,
	extraOverviewQueries: () => ({}),
	orderProperties: ["seasonNumber"],
	activityEpisode: (row) => ({
		id: row.episodeId,
		name: row.episodeName,
		runtime: row.episodeRuntime,
		episodeNumber: row.episodeNumber,
	}),
	coverageQuery: episodicParentCoverageQuery({
		slug: "show",
		alias: "nested",
		episodeSchemaSlug: "show-episode",
		relationshipSlug: "show-season-to-show-episode",
	}),
});

const rows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(items, { limit: 100, hasMore: false, nextCursor: null });

const aggregateRows = (items: readonly Record<string, unknown>[]) => ({
	items,
	type: "aggregate" as const,
	pageInfo: { limit: 500, hasMore: false, nextCursor: null },
});

const progressRows = (items: readonly Record<string, unknown>[]) =>
	rows(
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

const ACTIVITY_INPUT = {
	coverageLimit: 50,
	entityId: "parent-1",
	parentEventLimit: 60,
	episodeEventLimit: 100,
	collectionEventLimit: 40,
	episodeProgressLimit: 100,
	timeZone: TimeZone.make("UTC"),
};

const COVERAGE_ROW = { id: "parent-1", episodeTotal: 6, watchedTotal: 2, upcomingTotal: 0 };

const activityRecipe = () =>
	bindRecipe(fixtureRecipes.activityRecipe({ reference: { kind: "self" } }), {
		entityId: { ...ACTIVITY_INPUT, reference: { kind: "self" } }.entityId,
	});
const PARENT_EVENT_ROW = {
	text: null,
	rating: null,
	properties: {},
	timeSpent: null,
	isSpoiler: null,
	startedOn: null,
	consumedOn: null,
	dateUnknown: null,
	entityId: "entity-1",
	sessionEntityId: null,
	id: "parent-complete",
	eventSchemaSlug: "complete",
	createdAt: "2024-02-02T10:00:00.000Z",
	occurredAt: "2024-02-02T09:00:00.000Z",
};

const EPISODE_EVENT_ROW = {
	text: null,
	rating: null,
	properties: {},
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
	consumedOn: null,
	episodeNumber: 3,
	progressPercent: 40,
	episodeRuntime: null,
	id: "episode-progress",
	episodeId: "episode-3",
	episodeName: "Behind the scenes",
	createdAt: "2024-02-03T10:00:00.000Z",
	occurredAt: "2024-02-03T09:00:00.000Z",
};

const COLLECTION_EVENT_ROW = {
	id: "collection-added",
	collectionName: "Watchlist",
	collectionId: "collection-1",
	createdAt: "2024-01-31T10:00:00.000Z",
	occurredAt: "2024-01-31T09:00:00.000Z",
	eventSchemaSlug: "add-entity-to-collection",
};

const WATCH_DAY_ROW = {
	missing: 0,
	minutes: 45,
	runtime: 31,
	episodeNumber: 1,
	episodeId: "episode-1",
	episodeName: "The Arrest",
	day: "2024-02-01T00:00:00.000Z",
	lastWatchedAt: "2024-02-01T20:00:00.000Z",
};

const decodeActivity = (
	input: {
		readonly watchCount?: number;
		readonly coverage?: readonly Record<string, unknown>[];
		readonly watchDays?: readonly Record<string, unknown>[];
		readonly parentEvents?: readonly Record<string, unknown>[];
		readonly seasonEvents?: readonly Record<string, unknown>[];
		readonly episodeEvents?: readonly Record<string, unknown>[];
		readonly watchDayReviews?: readonly Record<string, unknown>[];
		readonly watchDaySources?: readonly Record<string, unknown>[];
		readonly episodeProgress?: readonly Record<string, unknown>[];
		readonly collectionEvents?: readonly Record<string, unknown>[];
	} = {},
) =>
	activityRecipe().decode({
		data: {
			parentEvents: rows(input.parentEvents ?? []),
			seasonEvents: rows(input.seasonEvents ?? []),
			episodeEvents: rows(input.episodeEvents ?? []),
			coverage: rows(input.coverage ?? [COVERAGE_ROW]),
			watchDayReviews: rows(input.watchDayReviews ?? []),
			collectionEvents: rows(input.collectionEvents ?? []),
			episodeProgress: progressRows(input.episodeProgress ?? []),
			watchDaySources: aggregateRows(input.watchDaySources ?? []),
			watchDays: aggregateRows(input.watchDays ?? [WATCH_DAY_ROW]),
			totals: rows([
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

const nextUpOf = (recipes: typeof nestedRecipes | typeof fixtureRecipes) => {
	const summary = bindRecipe(recipes.summaryRecipe({ reference: { kind: "self" } }), {
		entityId: "parent-1",
	}).document.queries["summary"];
	if (summary?.output.type !== "rows") {
		throw new Error("Expected a summary rows query");
	}
	const nextUp = summary.output.include?.find((include) => include.key === "nextUp");
	if (nextUp === undefined) {
		throw new Error("Expected a next-up include");
	}
	return nextUp;
};

describe("episodic media recipes", () => {
	it("selects the parent summary with its episodic state and episode aggregates", () => {
		const recipe = bindRecipe(fixtureRecipes.summaryRecipe({ reference: { kind: "self" } }), {
			entityId: "parent-1",
		});
		const summary = recipe.document.queries["summary"];
		if (summary?.output.type !== "rows") {
			throw new Error("Expected a summary rows query");
		}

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
		]);
		expect(summary.output.include?.[0]).toMatchObject({ limit: 6, key: "collections" });
		const genres = summary.output.include?.find((include) => include.key === "genres");
		if (genres === undefined || !("fields" in genres)) {
			throw new Error("Expected the genres include");
		}
		expect(genres).toMatchObject({ limit: 100, key: "genres" });
		expect(JSON.stringify(genres.where)).toContain("podcast-to-genre");
	});

	it("resolves next up forward past an anchor for a show and newest first for a podcast", () => {
		const candidates = (recipes: typeof nestedRecipes | typeof fixtureRecipes) => {
			const nextUp = nextUpOf(recipes);
			expect(nextUp.limit).toBe(1);
			if (nextUp.where?.type !== "comparison" || nextUp.where.right.type !== "coalesce") {
				throw new Error("Expected next up by its in-progress or following episode ID");
			}
			return nextUp.where.right.values.map((value) => {
				if (value.type !== "first") {
					throw new Error("Expected a first episode ID");
				}
				return value;
			});
		};
		const show = candidates(nestedRecipes);
		const podcast = candidates(fixtureRecipes);

		expect(show.map(({ orderBy }) => orderBy.map((order) => order.direction))).toEqual([
			["asc", "asc", "asc"],
			["asc", "asc", "asc"],
		]);
		expect(podcast.map(({ orderBy }) => orderBy.map((order) => order.direction))).toEqual([
			["desc", "desc"],
			["desc", "desc"],
		]);
		expect(JSON.stringify(show[1])).toContain('"alias":"nextUpAnchor"');
		expect(JSON.stringify(podcast[1])).not.toContain('"alias":"nextUpAnchor"');
	});

	it("counts only aired regular episodes and reports the unaired ones as upcoming", () => {
		const nested = JSON.stringify(nestedRecipes.presentationSource.fields);
		const flat = JSON.stringify(fixtureRecipes.presentationSource.fields);

		for (const document of [nested, flat]) {
			expect(document).toContain('"name":"reportingTimeZone"');
			expect(document).toContain('"airingAt"');
			expect(document).toContain('"field":"occursAt"');
		}
		expect(nested).toContain('"seasonNumber"');
		expect(flat).not.toContain('"seasonNumber"');
	});

	it("counts a flat parent's episodes through its own relationship", () => {
		const document = JSON.stringify(fixtureRecipes.presentationSource.fields);

		expect(document).toContain("podcast-to-podcast-episode");
		expect(document).not.toContain("show-season-to-show-episode");
	});

	it("counts a nested parent's episodes through its seasons", () => {
		const document = JSON.stringify(nestedRecipes.presentationSource.fields);

		expect(document).toContain("show-to-show-season");
		expect(document).toContain("show-season-to-show-episode");
	});

	it("reaches episode activity through the parent's nesting instead of the event session", () => {
		const flat = activityRecipe().document.queries["episodeEvents"];
		const nested = bindRecipe(nestedRecipes.activityRecipe({ reference: { kind: "self" } }), {
			entityId: { ...ACTIVITY_INPUT, reference: { kind: "self" } }.entityId,
		}).document.queries["episodeEvents"];
		if (flat?.output.type !== "rows" || nested?.output.type !== "rows") {
			throw new Error("Expected episode event rows queries");
		}
		const flatMembership =
			flat.where?.type === "and"
				? flat.where.predicates.find((predicate) => predicate.type === "exists")
				: undefined;
		const nestedMembership =
			nested.where?.type === "and"
				? nested.where.predicates.find((predicate) => predicate.type === "exists")
				: undefined;
		if (flatMembership?.type !== "exists" || nestedMembership?.type !== "exists") {
			throw new Error("Expected episode membership existence predicates");
		}

		expect(JSON.stringify(flat.where)).not.toContain("sessionEntityId");
		expect(flatMembership.query.joins).toBeUndefined();
		expect(nestedMembership.query.joins).toHaveLength(2);
	});

	it("orders in-progress episodes by the schema's own episode ordering", () => {
		const flat = activityRecipe().document.queries["episodeProgress"];
		const nested = bindRecipe(nestedRecipes.activityRecipe({ reference: { kind: "self" } }), {
			entityId: { ...ACTIVITY_INPUT, reference: { kind: "self" } }.entityId,
		}).document.queries["episodeProgress"];
		if (flat?.output.type !== "rows" || nested?.output.type !== "rows") {
			throw new Error("Expected progress rows queries");
		}

		expect(flat.output.orderBy).toHaveLength(2);
		expect(nested.output.orderBy).toHaveLength(3);
	});

	it("selects one collapsed progress milestone for every episode that recorded progress", () => {
		const episodeProgress = activityRecipe().document.queries["episodeProgress"];
		if (episodeProgress?.output.type !== "rows") {
			throw new Error("Expected progress rows query");
		}
		const milestone = episodeProgress.output.include?.[0];

		expect(milestone).toMatchObject({
			limit: 1,
			key: "milestone",
			orderBy: [
				{ direction: "desc", expr: { field: "occurredAt" } },
				{ direction: "desc", expr: { field: "createdAt" } },
				{ direction: "desc", expr: { field: "id" } },
			],
		});
		expect(
			milestone && "fields" in milestone
				? milestone.fields.map((field) => ("key" in field ? field.key : null))
				: [],
		).toEqual([
			"id",
			"entityId",
			"occurredAt",
			"sessionEntityId",
			"properties",
			"createdAt",
			"consumedOn",
			"progressPercent",
			"consumptionMinutes",
		]);
	});
	it("uses the production preview limits on every activity page", () => {
		const document = activityRecipe().document;
		const parentEvents = document.queries["parentEvents"];
		const episodeEvents = document.queries["episodeEvents"];
		const collectionEvents = document.queries["collectionEvents"];
		if (
			parentEvents?.output.type !== "rows" ||
			episodeEvents?.output.type !== "rows" ||
			collectionEvents?.output.type !== "rows"
		) {
			throw new Error("Expected parent, episode and collection rows queries");
		}

		expect(parentEvents.joins).toBeUndefined();
		expect(parentEvents.output.pagination).toMatchObject({ limit: 60 });
		expect(episodeEvents.output.pagination).toMatchObject({ limit: 100 });
		expect(collectionEvents.output.pagination).toMatchObject({ limit: 60 });
	});

	it("merges parent, episode and progress rows into one descending event order", () => {
		const sameInstant = { occurredAt: "2024-02-04T09:00:00.000Z" };

		expect(
			decodeActivity({
				episodeEvents: [EPISODE_EVENT_ROW],
				episodeProgress: [EPISODE_PROGRESS_ROW],
				parentEvents: [
					{ ...PARENT_EVENT_ROW, ...sameInstant, id: "b", createdAt: "2024-02-04T10:00:00.000Z" },
					{ ...PARENT_EVENT_ROW, ...sameInstant, id: "a", createdAt: "2024-02-04T10:00:00.000Z" },
					{ ...PARENT_EVENT_ROW, ...sameInstant, id: "c", createdAt: "2024-02-04T11:00:00.000Z" },
				],
			}),
		).toMatchObject({
			success: {
				truncated: false,
				events: [
					{ id: "c" },
					{ id: "b" },
					{ id: "a" },
					{ id: "episode-progress" },
					{ id: "episode-review" },
				],
			},
		});
	});

	it("carries season reviews with their season identity", () => {
		expect(
			decodeActivity({
				seasonEvents: [
					{
						...PARENT_EVENT_ROW,
						seasonNumber: 2,
						id: "season-review",
						seasonId: "season-2",
						seasonName: "Season 2",
					},
				],
			}),
		).toMatchObject({
			success: {
				events: [
					{
						kind: "season",
						id: "season-review",
						eventSchemaSlug: "review",
						season: { id: "season-2", seasonNumber: 2, name: "Season 2" },
					},
				],
			},
		});
	});

	it("keeps parent activity separate from episode activity without duplicating rows", () => {
		const decoded = decodeActivity({
			parentEvents: [PARENT_EVENT_ROW],
			episodeEvents: [EPISODE_EVENT_ROW],
			episodeProgress: [EPISODE_PROGRESS_ROW],
		});
		if (decoded._tag === "Failure") {
			throw new Error("Expected a decoded activity result");
		}

		expect(decoded.success.events.map((event) => event.kind)).toEqual([
			"episode",
			"parent",
			"episode",
		]);
		expect(decoded.success.events.filter((event) => event.kind === "parent")).toMatchObject([
			{ id: "parent-complete", eventSchemaSlug: "complete" },
		]);
	});

	it("decodes episode progress with the episode identity the row carries", () => {
		expect(decodeActivity({ episodeProgress: [EPISODE_PROGRESS_ROW] })).toMatchObject({
			success: {
				events: [
					{
						progressPercent: 40,
						eventSchemaSlug: "progress",
						episode: {
							runtime: null,
							id: "episode-3",
							episodeNumber: 3,
							name: "Behind the scenes",
						},
					},
				],
			},
		});
	});

	it("decodes activity whose optional event properties were never recorded", () => {
		expect(
			decodeActivity({
				parentEvents: [{ ...PARENT_EVENT_ROW, eventSchemaSlug: "review" }],
				episodeProgress: [{ ...EPISODE_PROGRESS_ROW, progressPercent: null }],
				episodeEvents: [
					{ ...EPISODE_EVENT_ROW, timeSpent: null, consumedOn: null, episodeRuntime: null },
				],
			}),
		).toMatchObject({
			success: {
				events: [
					{ consumedOn: null, progressPercent: null },
					{ text: null, rating: null, isSpoiler: null, eventSchemaSlug: "review" },
					{ timeSpent: null, consumedOn: null, episode: { runtime: null } },
				],
			},
		});
	});

	it("decodes collection membership changes into the shared descending event order", () => {
		expect(
			decodeActivity({
				parentEvents: [PARENT_EVENT_ROW],
				collectionEvents: [
					COLLECTION_EVENT_ROW,
					{
						...COLLECTION_EVENT_ROW,
						id: "collection-removed",
						createdAt: "2024-02-03T10:00:00.000Z",
						occurredAt: "2024-02-03T09:00:00.000Z",
						eventSchemaSlug: "remove-entity-from-collection",
					},
				],
			}),
		).toMatchObject({
			success: {
				events: [
					{
						kind: "collection",
						id: "collection-removed",
						eventSchemaSlug: "remove-entity-from-collection",
						collection: { name: "Watchlist", id: "collection-1" },
					},
					{ kind: "parent", id: "parent-complete" },
					{ kind: "collection", id: "collection-added" },
				],
			},
		});
	});

	it("finds watch-day reviews from review events that name a watch-day completion", () => {
		const query = activityRecipe().document.queries["watchDayReviews"];
		if (query?.output.type !== "rows") {
			throw new Error("Expected watch-day review rows query");
		}
		const [linked] = query.joins ?? [];
		if (linked?.type === "jsonElements") {
			throw new Error("Expected the named completion join");
		}

		expect(JSON.stringify(query.where)).toContain('"value":"review"');
		expect(JSON.stringify(linked?.on)).toContain("consumptionEventId");
		expect(query.output.pagination).toMatchObject({ limit: 100 });
	});

	it("attaches the completions reviews name to their watch day and episode", () => {
		const event = { day: WATCH_DAY_ROW.day, episodeId: "episode-1" };
		expect(
			decodeActivity({
				watchDayReviews: [
					{ ...event, id: "watch-1" },
					{ ...event, id: "watch-2" },
					{ ...event, id: "other", episodeId: "episode-2" },
				],
			}),
		).toMatchObject({ success: { watchDays: [{ eventIds: ["watch-1", "watch-2"] }] } });
	});

	it("lists the sources each watch day's episode was watched on", () => {
		const watched = { watches: 1, day: WATCH_DAY_ROW.day, episodeId: "episode-1" };
		expect(
			decodeActivity({
				watchDaySources: [
					{ ...watched, source: "Jellyfin" },
					{ ...watched, source: "Plex" },
					{ ...watched, source: "Netflix", episodeId: "episode-2" },
				],
			}),
		).toMatchObject({ success: { watchDays: [{ consumedOn: ["Jellyfin", "Plex"] }] } });
	});

	it("reports truncation when watch-day sources hold more rows", () => {
		expect(
			activityRecipe().decode({
				data: {
					parentEvents: rows([]),
					seasonEvents: rows([]),
					episodeEvents: rows([]),
					watchDayReviews: rows([]),
					collectionEvents: rows([]),
					coverage: rows([COVERAGE_ROW]),
					episodeProgress: progressRows([]),
					watchDays: aggregateRows([WATCH_DAY_ROW]),
					watchDaySources: {
						...aggregateRows([]),
						pageInfo: { limit: 1000, hasMore: true, nextCursor: "source-cursor" },
					},
					totals: rows([
						{
							episodeTotal: 0,
							watchedTotal: 0,
							upcomingTotal: 0,
							consumedAmount: 66,
							completionCount: 1,
							historyEventCount: 0,
							unknownAmountCount: 0,
							consumptionProcessing: "ready",
						},
					]),
				},
			}),
		).toMatchObject({ success: { truncated: true, hasMoreActivities: true } });
	});

	it("reports truncation when any activity page holds more rows", () => {
		expect(
			activityRecipe().decode({
				data: {
					parentEvents: rows([]),
					seasonEvents: rows([]),
					watchDayReviews: rows([]),
					collectionEvents: rows([]),
					coverage: rows([COVERAGE_ROW]),
					episodeProgress: progressRows([]),
					watchDaySources: aggregateRows([]),
					watchDays: aggregateRows([WATCH_DAY_ROW]),
					episodeEvents: rowsResult([EPISODE_EVENT_ROW], {
						limit: 100,
						hasMore: true,
						nextCursor: "episode-cursor",
					}),
					totals: rows([
						{
							episodeTotal: 0,
							watchedTotal: 0,
							upcomingTotal: 0,
							consumedAmount: 66,
							completionCount: 1,
							historyEventCount: 0,
							unknownAmountCount: 0,
							consumptionProcessing: "ready",
						},
					]),
				},
			}),
		).toMatchObject({ success: { truncated: true } });
	});

	it("rejects activity whose event schema slug is outside the media lifecycle", () => {
		expect(
			decodeActivity({ parentEvents: [{ ...PARENT_EVENT_ROW, eventSchemaSlug: "watched" }] })._tag,
		).toBe("Failure");
	});

	it("decodes a parent with no recorded activity as an empty event list", () => {
		expect(decodeActivity()).toMatchObject({ success: { events: [], truncated: false } });
	});

	it("carries the coverage rows and watch count the schema asked for", () => {
		expect(decodeActivity({ watchCount: 3 })).toMatchObject({
			success: { watchCount: 3, coverage: [{ id: "parent-1", episodeTotal: 6, watchedTotal: 2 }] },
		});
	});
});

describe("episodic watch days", () => {
	it("leaves completions with an unknown date out of the watch-day buckets", () => {
		const query = episodicWatchDaysQuery({
			limit: 10,
			alias: "days",
			orderProperties: [],
			episodeFields: () => ({}),
			entityId: literal("show-1"),
			reference: { kind: "self" },
			timeZone: TimeZone.make("UTC"),
			config: podcastEpisodicKindConfig,
		});

		expect(JSON.stringify(query)).toContain("dateUnknown");
	});
});
