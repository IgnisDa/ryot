import { describe, expect, it } from "bun:test";

import { assert } from "@ryot-io/testing/assert";

import { catalogMessage } from "../../shared/messages.generated";
import {
	decodeEpisodicActivity,
	episodicFirstWatchDayRow,
	episodicSameDayWatchRow,
	rewatchedEpisodicActivity,
} from "../../tests/client/episodic/activity-fixture";
import { episodicFixtureSchema } from "../../tests/client/episodic/schema-fixture";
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
	it("leaves out the time when no watched episode has a known length", () => {
		const { summary } = view();
		const labelsFor = (minutes: typeof summary.minutes) =>
			mediaEpisodicActivityFigures(
				testMediaCopy,
				{ ...summary, minutes },
				{ time: "Time", current: "Current", watches: "Watches", episodes: "Episodes" },
			).map(({ label }) => label);

		expect(labelsFor({ total: 0, missing: 2 })).not.toContain("Time");
		expect(labelsFor({ total: 45, missing: 1 })).toContain("Time");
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
});
