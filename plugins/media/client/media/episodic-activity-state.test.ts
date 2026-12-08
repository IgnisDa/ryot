import { describe, expect, it } from "bun:test";

import { assert } from "@ryot-io/testing/assert";

import { catalogMessage } from "../../shared/messages.generated";
import {
	decodeEpisodicActivity,
	emptyEpisodicActivity,
	episodicFirstWatchDayRow,
	episodicSameDayWatchRow,
	rewatchedEpisodicActivity,
} from "../../tests/client/episodic/activity-fixture";
import { episodicFixtureSchema } from "../../tests/client/episodic/schema-fixture";
import {
	malformedQueryResult,
	pendingQueryResult,
	readyQueryResult,
	transportErrorQueryResult,
} from "../../tests/client/query-result-fixture";
import { testMediaCopy } from "../../tests/client/test-text";
import {
	mediaEpisodicActivityFigures,
	mediaEpisodicActivityRow,
	mediaEpisodicEpisodesLabel,
} from "./episodic-activity-state";

const view = (input: Parameters<typeof decodeEpisodicActivity>[0] = {}) => {
	const mapped = episodicFixtureSchema.activityView(decodeEpisodicActivity(input));
	assert(mapped !== undefined);
	return mapped;
};

describe("episodic activity state", () => {
	it("uses canonical zero and missing minutes instead of provider or raw-event duration", () => {
		const episode = decodeEpisodicActivity().events.find((event) => event.kind === "episode");
		assert(episode?.kind === "episode");
		for (const minutes of [0, null]) {
			const row = mediaEpisodicActivityRow(
				{ ...episode, timeSpent: 90, consumptionMinutes: minutes, eventSchemaSlug: "complete" },
				{ order: () => [1], origin: () => catalogMessage("episode.number", { episode: 1 }) },
			);
			expect(row).toMatchObject({ type: "watch", episodes: [{ minutes: minutes ?? undefined }] });
		}
	});
	it("hides lifetime figures during repair while retaining current episode coverage", () => {
		const summary = view({ consumedAmount: 0, consumptionProcessing: "pending" }).summary;
		expect(summary.processing).toBe("pending");
		expect(mediaEpisodicEpisodesLabel(testMediaCopy, summary)).toBe("2 / 4");
		const figures = mediaEpisodicActivityFigures(testMediaCopy, summary, {
			time: "Time",
			current: "Current",
			watches: "Watches",
			episodes: "Episodes",
		});
		expect(figures).toContainEqual({ label: "Totals", detail: undefined, value: "Updating…" });
		expect(figures.some((figure) => figure.label === "Time" || figure.label === "Watches")).toBe(
			false,
		);
	});
	it("adds independent same-day episode quantities without replacing them with runtime", () => {
		const result = view({
			parentEvents: [],
			episodeEvents: [],
			episodeProgress: [],
			collectionEvents: [],
			watchDays: [
				episodicFirstWatchDayRow,
				{ ...episodicFirstWatchDayRow, minutes: 0.25, consumedOn: ["Plex"] },
			],
		});
		assert(result.timeline.layout === "flat");
		expect(result.timeline.rows[0]).toMatchObject({
			type: "watch",
			episodes: [{ minutes: 66.25 }],
		});
	});
	it("keeps each completion and progress log separate in complete history", () => {
		const episode = decodeEpisodicActivity().events.find((event) => event.kind === "episode");
		assert(episode?.kind === "episode");
		const complete = mediaEpisodicActivityRow(
			{ ...episode, timeSpent: 25, consumptionMinutes: 25, eventSchemaSlug: "complete" },
			{ order: () => [1], origin: () => catalogMessage("episode.number", { episode: 1 }) },
		);
		expect(complete).toMatchObject({
			type: "watch",
			key: `watch-${episode.id}`,
			episodes: [
				{
					minutes: 25,
					id: episode.episode.id,
					origin: catalogMessage("episode.number", { episode: 1 }),
				},
			],
		});
		const progress = mediaEpisodicActivityRow(
			{ ...episode, progressPercent: 45, eventSchemaSlug: "progress" },
			{ order: () => [1], origin: () => catalogMessage("episode.number", { episode: 1 }) },
		);
		expect(progress).toMatchObject({
			percent: 45,
			type: "progress",
			key: `progress-${episode.id}`,
			episode: { id: episode.episode.id, origin: catalogMessage("episode.number", { episode: 1 }) },
		});
	});
	it("maps query failures apart and reports an unrecorded history as empty", () => {
		expect(episodicFixtureSchema.mapActivity(pendingQueryResult())).toEqual({ status: "loading" });
		expect(episodicFixtureSchema.mapActivity(malformedQueryResult()).status).toBe("malformed");
		expect(episodicFixtureSchema.mapActivity(transportErrorQueryResult()).status).toBe(
			"transport-error",
		);
		expect(episodicFixtureSchema.mapActivity(readyQueryResult(emptyEpisodicActivity()))).toEqual({
			status: "empty",
		});
	});

	it("carries every source of a watch day", () => {
		const day = view({
			parentEvents: [],
			episodeEvents: [],
			episodeProgress: [],
			collectionEvents: [],
			watchDays: [{ ...episodicFirstWatchDayRow, consumedOn: ["Plex", "Netflix"] }],
		});
		assert(day.timeline.layout === "flat");
		const [row] = day.timeline.rows;
		assert(row.type === "watch");
		expect(row.sources).toEqual(["Plex", "Netflix"]);
	});

	it("labels a watch day once with the sources of every record and carries their event ids", () => {
		const first = { ...episodicFirstWatchDayRow, consumedOn: ["Plex"] };
		const second = { ...episodicSameDayWatchRow, consumedOn: ["plex", "Netflix"] };
		const day = view({
			parentEvents: [],
			episodeEvents: [],
			episodeProgress: [],
			collectionEvents: [],
			watchDays: [first, second],
			watchDayReviews: [
				{ id: "watch-1", day: first.day, episodeId: first.episodeId, consumedOn: first.consumedOn },
				{
					id: "watch-2",
					day: second.day,
					episodeId: second.episodeId,
					consumedOn: second.consumedOn,
				},
			],
		});
		assert(day.timeline.layout === "flat");
		const [row] = day.timeline.rows;
		assert(row.type === "watch");
		expect(row.sources).toEqual(["Plex", "Netflix"]);
		expect(row.consumptionEventIds).toEqual(["watch-1", "watch-2"]);
		expect(row.events).toEqual([]);
	});

	it("collapses a day of episode completions into one entry listing its episodes", () => {
		const day = view({
			parentEvents: [],
			episodeEvents: [],
			episodeProgress: [],
			collectionEvents: [],
			watchDays: [episodicFirstWatchDayRow, episodicSameDayWatchRow],
		});
		assert(day.timeline.layout === "flat");
		const [row] = day.timeline.rows;
		assert(row.type === "watch");

		expect(row.sources).toEqual(["Jellyfin"]);
		expect(row.episodes.map(({ name }) => name)).toEqual([
			"Episode 1: The Arrest",
			"Episode 2: The Interview",
		]);
		expect(episodicFixtureSchema.activityRowLabel(testMediaCopy, row)).toBe("Played 2 episodes");
	});

	it("orders a day of completions by its latest watch, not the start of the day", () => {
		const day = view({
			episodeEvents: [],
			episodeProgress: [],
			collectionEvents: [],
			watchDays: [episodicFirstWatchDayRow, episodicSameDayWatchRow],
			parentEvents: [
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
					id: "parent-library",
					sessionEntityId: null,
					createdAt: "2025-11-04T12:00:05.000Z",
					occurredAt: "2025-11-04T12:00:00.000Z",
					eventSchemaSlug: "add-to-media-library",
				},
			],
		});
		assert(day.timeline.layout === "flat");

		expect(day.timeline.rows.map((row) => [row.type, row.occurredAt])).toEqual([
			["watch", "2025-11-04T22:00:00.000Z"],
			["media-library", "2025-11-04T12:00:00.000Z"],
		]);
	});

	it("names the episode a single-episode day belongs to", () => {
		const single = view({
			parentEvents: [],
			episodeEvents: [],
			episodeProgress: [],
			collectionEvents: [],
			watchDays: [episodicFirstWatchDayRow],
		});
		assert(single.timeline.layout === "flat");
		const labels = single.timeline.rows.map((row) =>
			episodicFixtureSchema.activityRowLabel(testMediaCopy, row),
		);

		expect(labels).toEqual(["Played E1 · Episode 1: The Arrest"]);
	});

	it("labels every row kind from the schema's own copy", () => {
		const full = view({ watchDays: [] });
		const rows =
			full.timeline.layout === "flat" ? full.timeline.rows : full.timeline.completed[0].rows;
		const labels = rows.map((row) => episodicFixtureSchema.activityRowLabel(testMediaCopy, row));

		expect(labels).toContain("Reviewed the item");
		expect(labels).toContain("Finished the item");
		expect(labels).toContain("Reviewed Episode 1: The Arrest");
		expect(labels).toContain("40% through E3 · Behind the scenes");
		expect(labels).toContain("Added to the Watchlist collection");
		expect(labels).toContain("Added to media library");
	});

	it("names the beats the parent recorded", () => {
		const beats = view({
			watchDays: [],
			episodeEvents: [],
			episodeProgress: [],
			collectionEvents: [],
			parentEvents: [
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
					id: "parent-dropped",
					sessionEntityId: null,
					eventSchemaSlug: "dropped",
					createdAt: "2025-11-03T12:00:05.000Z",
					occurredAt: "2025-11-03T12:00:00.000Z",
				},
			],
		});
		assert(beats.timeline.layout === "flat");

		expect(
			beats.timeline.rows.map((row) => episodicFixtureSchema.activityRowLabel(testMediaCopy, row)),
		).toEqual(["Stopped the item"]);
	});

	it("keeps current coverage separate from lifetime watches and minutes", () => {
		const summary = view().summary;

		expect(summary.watches).toBe(1);
		expect(summary.minutes).toEqual({ total: 116, missing: 0 });
		expect<string>(mediaEpisodicEpisodesLabel(testMediaCopy, summary)).toBe("2 / 4");
		expect(view().coverage).toEqual([
			{
				total: 4,
				watched: 2,
				percent: 50,
				key: "parent-1",
				label: catalogMessage("property.episodes"),
			},
		]);
	});

	it("separates passes only once a second one is completed", () => {
		const rewatched = episodicFixtureSchema.activityView(rewatchedEpisodicActivity());
		assert(rewatched !== undefined);

		expect(rewatched.timeline.layout).toBe("segmented");
		expect(view().timeline.layout).toBe("flat");
	});

	it("marks a truncated window as partial", () => {
		expect(view({ truncated: true }).summary.span.bound).toBe("partial");
		expect(view().summary.span.bound).toBe("full");
	});
});
