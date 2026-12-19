import { describe, expect, it } from "bun:test";

import { catalogMessage } from "../../shared/messages.generated";
import { adaptWatcharrExportBatch } from "./watcharr";

describe("adaptWatcharrExportBatch", () => {
	it.each([
		[1, 10],
		[4, 40],
		[5, 50],
		[10, 100],
		[0, null],
	])("imports a ten-point rating of %s as %s", (score, rating) => {
		const result = adaptWatcharrExportBatch(
			[
				{
					thoughts: "",
					rating: score,
					pinned: false,
					status: "PLANNED",
					content: { tmdbId: 10, type: "movie", title: "Arrival" },
				},
			],
			0,
			25,
		);
		expect(result.failures).toEqual([]);
		expect(
			result.entityGroups
				.flatMap((group) => group.events)
				.filter((event) => event.eventSchemaSlug === "review")
				.map((event) => event.properties["rating"]),
		).toEqual(rating === null ? [] : [rating]);
	});

	it("preserves movie lifecycle, review, collection, and show episode assertions", () => {
		const exportRows = [
			{
				rating: 7,
				pinned: true,
				activity: [],
				thoughts: "Soon",
				status: "PLANNED",
				watchedEpisodes: [],
				content: { tmdbId: 10, type: "movie", title: "Arrival" },
			},
			{
				rating: 0,
				thoughts: "",
				pinned: false,
				status: "DROPPED",
				content: { tmdbId: 20, type: "tv", title: "Lost" },
				watchedEpisodes: [
					{
						seasonNumber: 1,
						episodeNumber: 2,
						status: "FINISHED",
						createdAt: "2026-01-02T09:00:00.000Z",
					},
				],
				activity: [
					{
						type: "EPISODE_WATCHED",
						customDate: "2026-01-02T10:00:00.000Z",
						data: JSON.stringify({ season: 1, episode: 2 }),
					},
				],
			},
		];

		const result = adaptWatcharrExportBatch(exportRows, 0, 25);

		expect(result.totalItems).toBe(2);
		expect(result.failures).toEqual([]);
		expect(result.entityGroups).toHaveLength(2);
		expect(result.entityGroups[0]).toMatchObject({
			collectionMemberships: [{ collectionName: "Pinned" }],
			entityRef: {
				kind: "resolved",
				externalId: "10",
				entitySchemaSlug: "movie",
				providerSlug: "movie.tmdb",
			},
			events: [
				{ properties: {}, eventSchemaSlug: "backlog" },
				{ eventSchemaSlug: "review", properties: { rating: 70, text: "Soon" } },
			],
		});
		expect(result.entityGroups[1]).toMatchObject({
			entityRef: {
				kind: "resolved",
				externalId: "20",
				entitySchemaSlug: "show",
				providerSlug: "show.tmdb",
			},
			events: [
				{
					eventSchemaSlug: "progress",
					properties: { progressPercent: 100 },
					occurredAt: "2026-01-02T10:00:00.000Z",
					unresolvedEpisode: { type: "show", seasonNumber: 1, episodeNumber: 2 },
				},
				{ properties: {}, eventSchemaSlug: "dropped", occurredAt: "2026-01-02T10:00:00.000Z" },
			],
		});
	});

	it("records malformed and unsupported source items within the requested batch", () => {
		const result = adaptWatcharrExportBatch(
			[
				{ pinned: true },
				{
					rating: 0,
					activity: [],
					thoughts: "",
					pinned: false,
					status: "PLANNED",
					watchedEpisodes: [],
					content: { tmdbId: 99, title: "Odd", type: "podcast" },
				},
			],
			0,
			25,
		);

		expect(result.entityGroups).toEqual([]);
		expect(result.failures).toHaveLength(2);
		expect(result.failures[0]).toMatchObject({ itemIndex: 0 });
		expect(result.failures[0]?.detail).toEqual(catalogMessage("import-failure.malformed-item"));
		expect(result.failures[1]).toMatchObject({
			itemIndex: 1,
			sourceLabel: "Odd",
			sourceIdentifier: "99",
			detail: catalogMessage("import-failure.unsupported-type", { type: "podcast" }),
		});
	});
});
