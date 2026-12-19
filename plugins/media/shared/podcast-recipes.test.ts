import { describe, expect, it } from "bun:test";

import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";

import { podcastEpisodesRecipe, podcastRecipes } from "./podcast-recipes";

const rows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(items, { limit: 1, hasMore: false, nextCursor: null });

const PODCAST_EPISODE_ROW = {
	runtime: 52,
	airingAt: null,
	id: "episode-9",
	episodeNumber: 9,
	restriction: null,
	state: "untracked",
	name: "The Interview",
	airingSourceUrl: null,
	publishDate: "2025-03-13",
	schemaSlug: "podcast-episode",
	description: "A long conversation.",
	translationStatus: { state: "idle", availability: "none" },
	populationStatus: { state: "succeeded", availability: "complete" },
	image: { type: "remote", url: "https://images.test/episode-9.jpg" },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
};

describe("media podcast query recipes", () => {
	it("lists podcast episodes newest first as a cursor-paged row query", () => {
		const recipe = bindRecipe(podcastEpisodesRecipe({ reference: { kind: "self" } }), {
			limit: 40,
			containerId: "podcast-1",
		});
		const episodes = recipe.document.queries["episodes"];
		if (episodes?.output.type !== "rows" || episodes.where?.type !== "and") {
			throw new Error("Expected a filtered episode rows query");
		}

		expect(Object.keys(recipe.document.queries)).toEqual(["episodes"]);
		expect(episodes.output.pagination).toEqual({ limit: 40 });
		expect(episodes.output.orderBy.map(({ direction }) => direction)).toEqual(["desc", "desc"]);
		expect(episodes.where.predicates[2]).toMatchObject({
			type: "comparison",
			right: { type: "literal", value: "podcast-1" },
		});
		expect(episodes.where.predicates[3]).toMatchObject({
			predicates: [
				{ right: { type: "literal", value: "podcast-to-podcast-episode" } },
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
		]);
	});

	it("resumes an episode list from the cursor the previous page handed back", () => {
		const recipe = bindRecipe(podcastEpisodesRecipe({ reference: { kind: "self" } }), {
			limit: 40,
			after: "cursor-1",
			containerId: "podcast-1",
		});
		const episodes = recipe.document.queries["episodes"];
		if (episodes?.output.type !== "rows") {
			throw new Error("Expected an episode rows query");
		}

		expect(episodes.output.pagination).toEqual({ limit: 40, after: "cursor-1" });
		expect(
			recipe.decode({
				data: {
					episodes: rowsResult([PODCAST_EPISODE_ROW], {
						limit: 40,
						hasMore: true,
						nextCursor: "cursor-2",
					}),
				},
			}),
		).toMatchObject({
			success: {
				pageInfo: { nextCursor: "cursor-2" },
				items: [{ id: "episode-9", state: "untracked" }],
			},
		});
	});

	it("covers every episode hanging off the podcast in one row", () => {
		const recipe = bindRecipe(podcastRecipes.summaryRecipe({ reference: { kind: "self" } }), {
			entityId: "podcast-1",
		});
		const summary = recipe.document.queries["summary"];
		if (summary?.output.type !== "rows") {
			throw new Error("Expected a summary rows query");
		}

		expect(summary.output.fields.map((field) => ("key" in field ? field.key : null))).toContain(
			"totalEpisodes",
		);
		expect(JSON.stringify(summary)).toContain("podcast-to-podcast-episode");
		expect(JSON.stringify(summary)).not.toContain("watchProviders");
	});

	it("adds the podcast's unlinked creators to the overview queries", () => {
		const recipe = bindRecipe(podcastRecipes.overviewRecipe({ reference: { kind: "self" } }), {
			entityId: "podcast-1",
		});

		expect(Object.keys(recipe.document.queries)).toEqual([
			"companies",
			"people",
			"recommendations",
			"creators",
		]);
		expect(
			recipe.decode({
				data: {
					people: rows([]),
					companies: rows([]),
					recommendations: rows([]),
					creators: rows([{ unlinkedCreators: [{ name: "Acme Media", roleCode: "publisher" }] }]),
				},
			}),
		).toMatchObject({
			success: { creators: { unlinkedCreators: [{ name: "Acme Media", roleCode: "publisher" }] } },
		});
	});

	it("selects the podcast episode counts for saved-view presentation", () => {
		expect(podcastRecipes.presentationSource.fields.map(({ key }) => key)).toEqual([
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
			"explicitLanguage",
		]);
	});
});
