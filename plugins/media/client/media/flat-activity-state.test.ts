import { describe, expect, it } from "bun:test";

import { testFormatters } from "@ryot-app/kernel-messages/testing";
import { assert } from "@ryot-app/testing/assert";
import { arrayContaining } from "@ryot-app/testing/matchers";

import {
	decodeFlatActivity,
	decodeUngroupedFlatActivity,
	emptyFlatActivity,
	flatBacklogEventRow,
	flatChapterProgressEventRow,
	flatCollectionAddedEventRow,
	flatCompletionEventRow,
	flatProgressEventRow,
	flatReviewEventRow,
	repeatedFlatActivity,
} from "../../tests/client/flat-media/activity-fixture";
import {
	fixtureSchema,
	ungroupedFixtureSchema,
} from "../../tests/client/flat-media/schema-fixture";
import { readyQueryResult } from "../../tests/client/query-result-fixture";
import { testMediaCopy, testMediaText } from "../../tests/client/test-text";
import { mediaActivityDateLabel } from "./activity-timeline";
import type { MediaFlatSchemaActivityView, MediaFlatSchemaRow } from "./flat-schema";

const viewOf = (input: Parameters<typeof decodeFlatActivity>[0] = {}) => {
	const view = fixtureSchema.activityView(decodeFlatActivity(input));
	assert(view !== undefined, "Expected a ready activity view");
	return view;
};

const allRows = (view: MediaFlatSchemaActivityView): readonly MediaFlatSchemaRow[] =>
	view.timeline.layout === "flat"
		? view.timeline.rows
		: [...(view.timeline.open ?? []), ...view.timeline.completed.flatMap((pass) => pass.rows)];

const labelsOf = (view: MediaFlatSchemaActivityView) =>
	allRows(view).map((row) => fixtureSchema.activityRowLabel(testMediaCopy, row));

const progressOn = (id: string, platform: string) => ({
	...flatProgressEventRow,
	id,
	properties: { platform },
});

const rowsFor = (...platforms: readonly string[]) =>
	allRows(
		viewOf({
			collectionEvents: [],
			events: platforms.map((platform, index) => progressOn(`progress-${index}`, platform)),
		}),
	);

describe("flat media activity state", () => {
	it("keeps repeated item occurrences independent and preserves calendar and unknown dates", () => {
		const view = viewOf({
			collectionEvents: [],
			events: [
				{
					...flatProgressEventRow,
					id: "one",
					eventSchemaSlug: "item-complete",
					properties: { calendarDate: "2025-11-02" },
					position: { position: 12.5, unit: "chapters" },
				},
				{
					...flatProgressEventRow,
					id: "two",
					eventSchemaSlug: "item-complete",
					properties: { dateUnknown: true },
					position: { position: 12.5, unit: "chapters" },
				},
			],
		});
		const rows = allRows(view);
		expect(rows).toHaveLength(2);
		expect(rows.every((row) => row.type === "item")).toBe(true);
		expect(
			rows.map((row) => mediaActivityDateLabel(testMediaText, testFormatters, row)).sort(),
		).toEqual(["2025-11-02", "Date unknown"]);
	});
	it("reports an empty record when nothing was ever tracked", () => {
		expect(fixtureSchema.activityView(emptyFlatActivity())).toBeUndefined();
		expect(fixtureSchema.mapActivity(readyQueryResult(emptyFlatActivity()))).toEqual({
			status: "empty",
		});
	});

	it("builds beats, progress, completions, reviews and collection changes into one timeline", () => {
		expect(labelsOf(viewOf())).toEqual([
			"Reviewed the item",
			"Finished the item",
			"42% through",
			"Added to the Watchlist collection",
			"Added to backlog",
			"Added to media library",
		]);
	});

	it("labels dropped and on-hold beats with the descriptor's copy", () => {
		const view = viewOf({
			collectionEvents: [],
			events: [
				{ ...flatBacklogEventRow, id: "dropped", eventSchemaSlug: "dropped" },
				{ ...flatBacklogEventRow, id: "on-hold", eventSchemaSlug: "on_hold" },
			],
		});

		expect(labelsOf(view)).toEqual<unknown>(arrayContaining(["Put on hold", "Stopped the item"]));
	});

	it("merges same-day progress on one platform and keeps another platform's apart", () => {
		expect(rowsFor("PC", "PC")).toHaveLength(1);
		expect(rowsFor("PC", "Steam Deck")).toHaveLength(2);
	});

	it("folds a same-day progress run into the completion it led to", () => {
		const view = viewOf({
			collectionEvents: [],
			events: [
				flatCompletionEventRow,
				{ ...flatProgressEventRow, occurredAt: "2025-11-04T10:00:00.000Z" },
			],
		});
		const [completion, ...rest] = allRows(view);

		assert(completion?.type === "completion");
		expect(completion.run).toEqual({ updates: 1, fromPercent: 42 });
		expect(rest).toEqual([]);
	});

	it("reads a progress event with no recorded percent as part-way through", () => {
		const view = viewOf({
			collectionEvents: [],
			events: [{ ...flatProgressEventRow, progressPercent: null }],
		});

		expect(labelsOf(view)).toEqual(["Part-way through"]);
	});

	it("keeps the review body and rating the reviewer recorded", () => {
		const review = allRows(viewOf()).find((row) => row.type === "review");

		assert(review?.type === "review");
		expect(review.rating).toBe(91);
		expect(review.body).toEqual({ isSpoiler: false, text: "The twist still lands." });
	});

	it("segments a repeated item into one timeline block per completion", () => {
		const view = fixtureSchema.activityView(repeatedFlatActivity());

		assert(view?.timeline.layout === "segmented");
		expect(view.timeline.completed.map((pass) => pass.completion.key)).toEqual([
			"completion-media-complete-repeat",
			"completion-media-complete",
		]);
	});

	it("dates a completion with an unknown date as Date unknown and keeps it out of day grouping", () => {
		const view = viewOf({
			collectionEvents: [],
			events: [
				{ ...flatCompletionEventRow, dateUnknown: true },
				{ ...flatProgressEventRow, occurredAt: flatCompletionEventRow.occurredAt },
			],
		});
		const completion = allRows(view).find((row) => row.type === "completion");
		const progress = allRows(view).find((row) => row.type === "progress");

		assert(completion?.type === "completion" && progress !== undefined);
		expect(completion.dateUnknown).toBe(true);
		expect(completion.dateKey).not.toBe(progress.dateKey);
		expect(mediaActivityDateLabel(testMediaText, testFormatters, completion)).toBe("Date unknown");
		expect(mediaActivityDateLabel(testMediaText, testFormatters, progress)).not.toBe(
			"Date unknown",
		);
	});

	it("keeps a single completion on the flat layout", () => {
		expect(viewOf().timeline.layout).toBe("flat");
	});

	it("reads completion totals and the consumed amount from the recipe rather than the loaded rows", () => {
		const view = viewOf({
			completionCount: 4,
			consumedAmount: 676,
			unknownAmountCount: 2,
			events: [flatBacklogEventRow],
		});

		expect(view.summary.completions).toBe(4);
		expect(view.summary.amount).toEqual({ total: 676, missing: 2 });
	});

	it("reads an absent consumed amount as zero", () => {
		expect(viewOf({ consumedAmount: null }).summary.amount).toEqual({ total: 0, missing: 0 });
	});

	it("reports a bounded span across the tracked range", () => {
		const { span } = viewOf().summary;

		assert(span.bound === "full");
		expect(span.days).toBe(5);
	});

	it("reports only the latest activity when the event window is truncated", () => {
		expect(viewOf({ truncated: true }).summary.span).toEqual({
			bound: "partial",
			latest: flatReviewEventRow.occurredAt,
		});
	});

	it("carries a schema's own event fields on its progress rows", () => {
		const view = ungroupedFixtureSchema.activityView(
			decodeUngroupedFlatActivity([flatChapterProgressEventRow]),
		);
		const progress = view?.timeline.layout === "flat" ? view.timeline.rows[0] : undefined;

		assert(progress?.type === "progress");
		expect(progress.extra.fixtureChapter).toBe(45);
		expect(ungroupedFixtureSchema.activityRowLabel(testMediaCopy, progress)).toBe("Chapter 45");
	});

	it("labels a collection removal apart from an addition", () => {
		const view = viewOf({
			events: [flatCompletionEventRow],
			collectionEvents: [
				{ ...flatCollectionAddedEventRow, eventSchemaSlug: "remove-entity-from-collection" },
			],
		});

		expect(labelsOf(view)).toContain("Removed from the Watchlist collection");
	});
});
