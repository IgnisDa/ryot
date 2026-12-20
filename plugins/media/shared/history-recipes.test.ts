import { describe, expect, it } from "bun:test";

import { Result } from "@ryot-io/plugin-kit/effect";
import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";

import { flatProgressEventRow } from "../tests/client/flat-media/activity-fixture";
import { historyRow } from "../tests/client/history-fixture";
import { animeRecipes } from "./anime-recipes";
import { showRecipes } from "./show-recipes";

const rows = (items: readonly unknown[], hasMore = false) =>
	rowsResult(items, { hasMore, limit: 2, nextCursor: hasMore ? "unused-source-cursor" : null });

describe("complete activity history recipes", () => {
	it("does not offer more history for truncated coverage alone, but includes older episode logs hidden by the summary", () => {
		const recipe = bindRecipe(showRecipes.activityRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});
		const data = {
			parentEvents: rows([]),
			seasonEvents: rows([]),
			episodeEvents: rows([]),
			coverage: rows([], true),
			watchDayReviews: rows([]),
			episodeProgress: rows([]),
			collectionEvents: rows([]),
			watchDays: {
				items: [],
				type: "aggregate",
				pageInfo: { limit: 1000, hasMore: false, nextCursor: null },
			},
			watchDaySources: {
				items: [],
				type: "aggregate",
				pageInfo: { limit: 1000, hasMore: false, nextCursor: null },
			},
			totals: rows([
				{
					episodeTotal: 0,
					watchedTotal: 0,
					upcomingTotal: 0,
					consumedAmount: 0,
					completionCount: 0,
					historyEventCount: 0,
					unknownAmountCount: 0,
					consumptionProcessing: "ready",
				},
			]),
		};
		expect(Result.getOrThrow(recipe.decode({ data }))).toMatchObject({
			truncated: true,
			hasMoreActivities: false,
		});
		expect(
			Result.getOrThrow(
				recipe.decode({
					data: {
						...data,
						totals: rows([
							{
								episodeTotal: 0,
								watchedTotal: 0,
								upcomingTotal: 0,
								consumedAmount: 0,
								completionCount: 0,
								historyEventCount: 1,
								unknownAmountCount: 0,
								consumptionProcessing: "ready",
							},
						]),
					},
				}),
			),
		).toMatchObject({ hasMoreActivities: true });
		const watchDay = {
			missing: 0,
			runtime: 40,
			minutes: 40,
			seasonNumber: 1,
			episodeNumber: 1,
			day: "2025-11-04",
			episodeName: "Pilot",
			episodeId: "episode-1",
			lastWatchedAt: "2025-11-04T21:00:00.000Z",
		};
		expect(
			Result.getOrThrow(
				recipe.decode({
					data: {
						...data,
						watchDays: { ...data.watchDays, items: [watchDay] },
						totals: rows([
							{
								episodeTotal: 0,
								watchedTotal: 0,
								upcomingTotal: 0,
								consumedAmount: 0,
								completionCount: 0,
								historyEventCount: 2,
								unknownAmountCount: 0,
								consumptionProcessing: "ready",
							},
						]),
					},
				}),
			).hasMoreActivities,
		).toBe(true);
	});
	it("offers more history when only season reviews are truncated", () => {
		const recipe = bindRecipe(showRecipes.activityRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});
		expect(
			Result.getOrThrow(
				recipe.decode({
					data: {
						coverage: rows([]),
						parentEvents: rows([]),
						episodeEvents: rows([]),
						watchDayReviews: rows([]),
						episodeProgress: rows([]),
						collectionEvents: rows([]),
						seasonEvents: rows([], true),
						watchDays: {
							items: [],
							type: "aggregate",
							pageInfo: { limit: 1000, hasMore: false, nextCursor: null },
						},
						watchDaySources: {
							items: [],
							type: "aggregate",
							pageInfo: { limit: 1000, hasMore: false, nextCursor: null },
						},
						totals: rows([
							{
								episodeTotal: 0,
								watchedTotal: 0,
								upcomingTotal: 0,
								consumedAmount: 0,
								completionCount: 0,
								historyEventCount: 0,
								unknownAmountCount: 0,
								consumptionProcessing: "ready",
							},
						]),
					},
				}),
			).hasMoreActivities,
		).toBe(true);
	});
	it("decodes the positional detail of a history event", () => {
		const recipe = animeRecipes.historyRecipe({ reference: { kind: "self" } });
		const page = Result.getOrThrow(
			recipe.decode({
				data: {
					history: rows([
						historyRow(recipe.document, "media", {
							...flatProgressEventRow,
							listState: null,
							position: { position: 7, unit: "episodes" },
						}),
					]),
				},
			}),
		);
		expect(page.items).toMatchObject([
			{ kind: "media", position: { position: 7, unit: "episodes" } },
		]);
	});
});
