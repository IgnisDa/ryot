import { describe, expect, it } from "bun:test";

import { EntityId, EventId } from "@ryot-io/plugin-kit/schema";
import { assert } from "@ryot-io/testing/assert";

import { catalogMessage } from "../../shared/messages.generated";
import {
	decodeFlatActivity,
	flatProgressEventRow,
	flatReviewEventRow,
} from "../../tests/client/flat-media/activity-fixture";
import { fixtureSchema } from "../../tests/client/flat-media/schema-fixture";
import { testMediaCopy } from "../../tests/client/test-text";
import { mergeActivityRuns } from "./activity-timeline";
import {
	mediaEpisodicActivityRow,
	type MediaEpisodicHistoryEvent,
	mediaEpisodicRangeSummary,
	type MediaEpisodicRow,
	type MediaEpisodicWatchedEpisode,
	mergeEpisodicRuns,
} from "./episodic-activity-state";
import { mediaFlatActivityFigures } from "./flat-activity-state";
import type { MediaFlatSchemaActivityView, MediaFlatSchemaRow } from "./flat-schema";

type TestEpisode = {
	readonly id: string;
	readonly name: string;
	readonly season: number;
	readonly number: number;
	readonly runtime: null | number;
};

const vocabulary = {
	order: (episode: TestEpisode) => [episode.season, episode.number],
	origin: (episode: TestEpisode) =>
		catalogMessage("show.episode-origin", { season: episode.season, episode: episode.number }),
};

const watched = (season: number, number: number): MediaEpisodicWatchedEpisode => {
	const episode = { season, number, name: "", runtime: null, id: `s${season}e${number}` };
	return {
		id: episode.id,
		minutes: undefined,
		name: `Episode ${number}`,
		order: vocabulary.order(episode),
		origin: vocabulary.origin(episode),
	};
};

const historyEvent = (input: {
	readonly id: string;
	readonly season: number;
	readonly number: number;
	readonly occurredAt: string;
	readonly progressPercent?: number;
	readonly slug: "complete" | "progress";
	readonly consumedOn?: readonly string[];
}): MediaEpisodicHistoryEvent<TestEpisode> => ({
	text: null,
	rating: null,
	properties: {},
	kind: "episode",
	timeSpent: null,
	isSpoiler: null,
	sessionEntityId: null,
	consumptionMinutes: null,
	id: EventId.make(input.id),
	eventSchemaSlug: input.slug,
	createdAt: input.occurredAt,
	occurredAt: input.occurredAt,
	consumedOn: input.consumedOn ?? null,
	progressPercent: input.progressPercent ?? null,
	entityId: EntityId.make(`s${input.season}e${input.number}`),
	episode: {
		runtime: null,
		season: input.season,
		number: input.number,
		name: `Episode ${input.number}`,
		id: `s${input.season}e${input.number}`,
	},
});

const historyRows = (events: readonly MediaEpisodicHistoryEvent<TestEpisode>[]) =>
	mergeActivityRuns<MediaEpisodicRow>(
		events.map((event) => mediaEpisodicActivityRow(event, vocabulary)),
		mergeEpisodicRuns,
	);

describe("episodic activity runs", () => {
	it("merges a catch-up batch logged at one instant into one watch row in episode order", () => {
		const rows = historyRows(
			[5, 2, 4, 1, 3].map((number, index) =>
				historyEvent({
					number,
					season: 1,
					slug: "complete",
					consumedOn: ["Plex"],
					id: `event-${index}`,
					occurredAt: "2026-01-05T10:00:00.000Z",
				}),
			),
		);
		const [row] = rows;

		assert(row?.type === "watch");
		expect(rows).toHaveLength(1);
		expect<string[]>(row.episodes.map(({ origin }) => testMediaCopy.local(origin))).toEqual([
			"S1 · E1",
			"S1 · E2",
			"S1 · E3",
			"S1 · E4",
			"S1 · E5",
		]);
	});

	it("keeps watches apart when their source or instant differs", () => {
		const base = { season: 1, slug: "complete", occurredAt: "2026-01-05T10:00:00.000Z" } as const;
		const rows = historyRows([
			historyEvent({ ...base, id: "a", number: 1, consumedOn: ["Plex"] }),
			historyEvent({ ...base, id: "b", number: 2, consumedOn: ["Jellyfin"] }),
			historyEvent({
				...base,
				id: "c",
				number: 3,
				consumedOn: ["Jellyfin"],
				occurredAt: "2026-01-04T10:00:00.000Z",
			}),
		]);

		expect(rows.map(({ type }) => type)).toEqual(["watch", "watch", "watch"]);
	});

	it("merges adjacent progress on one episode into a run and keeps the newest percent", () => {
		const rows = historyRows(
			[99, 70, 40, 10].map((percent, index) =>
				historyEvent({
					number: 3,
					season: 9,
					id: `p-${index}`,
					slug: "progress",
					progressPercent: percent,
					occurredAt: `2026-01-05T10:0${4 - index}:00.000Z`,
				}),
			),
		);
		const [row] = rows;

		assert(row?.type === "progress");
		expect(rows).toHaveLength(1);
		expect(row.percent).toBe(99);
		expect(row.run).toEqual({ updates: 4, fromPercent: 10 });
	});

	it("does not merge progress on different episodes or progress that is not adjacent", () => {
		const progress = (id: string, number: number, minute: number) =>
			historyEvent({
				id,
				number,
				season: 1,
				slug: "progress",
				progressPercent: 50,
				occurredAt: `2026-01-05T10:0${minute}:00.000Z`,
			});
		const watch = historyEvent({
			season: 1,
			number: 1,
			id: "watch",
			slug: "complete",
			occurredAt: "2026-01-05T10:02:30.000Z",
		});

		expect(historyRows([progress("a", 1, 3), progress("b", 2, 2)])).toHaveLength(2);
		const [later, finished] = historyRows([progress("a", 1, 3), watch, progress("b", 1, 1)]);
		expect(later?.type).toBe("progress");
		assert(finished?.type === "watch");
		expect(finished.run).toEqual({ updates: 1, fromPercent: 50 });
	});

	it("folds the progress run that finished an episode into its watch", () => {
		const progress = (id: string, number: number, minute: number, progressPercent: number) =>
			historyEvent({
				id,
				number,
				season: 1,
				progressPercent,
				slug: "progress",
				occurredAt: `2026-01-05T10:0${minute}:00.000Z`,
			});
		const watch = historyEvent({
			season: 1,
			number: 1,
			id: "watch",
			slug: "complete",
			occurredAt: "2026-01-05T10:05:00.000Z",
		});

		const rows = historyRows([
			watch,
			progress("c", 1, 4, 100),
			progress("b", 1, 3, 40),
			progress("a", 2, 2, 90),
		]);

		expect(rows.map((row) => row.type)).toEqual(["watch", "progress"]);
		assert(rows[0]?.type === "watch");
		expect(rows[0].run).toEqual({ updates: 2, fromPercent: 40 });
	});
});

describe("episodic range summary", () => {
	it("joins contiguous stretches of a season and splits at gaps and season changes", () => {
		const episodes = [
			...Array.from({ length: 23 }, (_, index) => watched(3, index + 1)),
			...Array.from({ length: 14 }, (_, index) => watched(4, index + 1)),
		];

		expect(mediaEpisodicRangeSummary(testMediaCopy, episodes)).toBe(
			"S3 · E1 – S3 · E23 and S4 · E1 – S4 · E14",
		);
		expect(
			mediaEpisodicRangeSummary(testMediaCopy, [watched(1, 1), watched(1, 2), watched(1, 5)]),
		).toBe("S1 · E1 – S1 · E2 and S1 · E5");
	});
});

const viewOf = (input: Parameters<typeof decodeFlatActivity>[0] = {}) => {
	const view = fixtureSchema.activityView(decodeFlatActivity(input));
	assert(view !== undefined, "Expected a ready activity view");
	return view;
};

const rowsOf = (view: MediaFlatSchemaActivityView): readonly MediaFlatSchemaRow[] =>
	view.timeline.layout === "flat" ? view.timeline.rows : [];

const progressAt = (minute: number, percent: number) => ({
	...flatProgressEventRow,
	progressPercent: percent,
	id: `progress-${minute}`,
	occurredAt: `2025-11-03T12:0${minute}:00.000Z`,
});

describe("flat media activity runs and figures", () => {
	it("folds adjacent progress updates into a run anchored on the newest one", () => {
		const rows = rowsOf(
			viewOf({
				collectionEvents: [],
				events: [progressAt(1, 10), progressAt(2, 30), progressAt(3, 98.99)],
			}),
		);
		const [row] = rows;

		assert(row?.type === "progress");
		expect(rows).toHaveLength(1);
		expect(row.percent).toBe(98.99);
		expect(row.run).toEqual({ updates: 3, fromPercent: 10 });
		expect(row.key).toBe("progress-progress-3");
	});

	it("keeps progress apart when another event sits between the updates", () => {
		const rows = rowsOf(
			viewOf({
				collectionEvents: [],
				events: [
					progressAt(1, 10),
					{ ...flatReviewEventRow, occurredAt: "2025-11-03T12:02:00.000Z" },
					progressAt(3, 30),
				],
			}),
		);

		expect(rows.map(({ type }) => type)).toEqual(["progress", "review", "progress"]);
	});

	it("leads with the latest progress and hides an empty amount while nothing is completed", () => {
		const view = viewOf({
			completionCount: 0,
			consumedAmount: null,
			collectionEvents: [],
			unknownAmountCount: 2,
			events: [progressAt(1, 10), progressAt(2, 42.5)],
		});
		const figures = mediaFlatActivityFigures(testMediaCopy, view.summary, {
			completions: "Reads",
			measure: { value: () => "0", label: catalogMessage("property.pages") },
		});

		expect(figures[0]).toEqual({ value: "42.5%", label: "Progress", detail: undefined });
		expect(figures.map(({ label }) => label)).not.toContain("Pages");
	});
});
