import { describe, expect, it } from "bun:test";

import { testFormatters, testKernelText } from "@ryot-io/kernel-messages/testing";
import { EntityId, EntitySchemaSlug, TimeZone } from "@ryot-io/plugin-kit/schema";
import { metricDeltaDisplay, metricFormat } from "@ryot-io/plugin-ui-sdk";
import { stringMatching } from "@ryot-io/testing/matchers";

import type { WorkoutListItem, WorkoutSummary } from "../../shared/workout-list-recipes";
import { testFitnessText } from "../../tests/client/test-text";
import { formatSetMain } from "../workout/format";
import {
	buildHeatmap,
	buildSummaryTiles,
	buildWorkoutCards,
	cardVolume,
	comparisonLabel,
	describeDuration,
	groupByWeek,
	summaryWindows,
} from "./model";

const now = new Date("2026-10-18T12:00:00.000Z");

const testFormat = metricFormat(testKernelText, testFormatters);

it("uses reporting-calendar boundaries across daylight-saving changes", () => {
	const windows = summaryWindows(
		"7D",
		new Date("2026-11-01T18:00:00.000Z"),
		TimeZone.make("America/New_York"),
	);
	expect(windows.current).toMatchObject({
		endAt: "2026-11-02T05:00:00.000Z",
		startAt: "2026-10-26T04:00:00.000Z",
	});
	expect(windows.previous).toMatchObject({
		endAt: "2026-10-26T04:00:00.000Z",
		startAt: "2026-10-19T04:00:00.000Z",
	});
});

const set = (
	exerciseId: string,
	exerciseOrder: number,
	overrides: Partial<WorkoutListItem["sets"][number]> = {},
): WorkoutListItem["sets"][number] => ({
	reps: 5,
	exerciseId,
	oneRm: null,
	weight: 100,
	setOrder: 0,
	exerciseOrder,
	duration: null,
	distance: null,
	personalBests: null,
	exerciseName: exerciseId,
	exerciseKind: "reps_and_weight",
	id: `${exerciseId}-${exerciseOrder}-${overrides.setOrder ?? 0}`,
	...overrides,
});

const workout = (overrides: Partial<WorkoutListItem> = {}): WorkoutListItem => ({
	sets: [],
	setCount: 0,
	name: "Legs",
	volume: 1000,
	entityId: "w1",
	template: null,
	muscleCount: 0,
	exerciseCount: 0,
	personalBests: 0,
	processing: "ready",
	activeDuration: 3600,
	repeatedFromId: null,
	previousTemplateWorkoutId: null,
	endedAt: "2026-10-14T18:30:00.000Z",
	startedAt: "2026-10-14T17:00:00.000Z",
	muscles: { items: [], pageInfo: { limit: 3, hasMore: false } },
	comparisons: { items: [], pageInfo: { limit: 1, hasMore: false } },
	...overrides,
});

const template: NonNullable<WorkoutListItem["template"]> = {
	comment: null,
	name: "Legs B",
	id: EntityId.make("t1"),
	createdAt: "2026-01-01T00:00:00.000Z",
	schemaSlug: EntitySchemaSlug.make("workout-template"),
};

const cards = (items: readonly WorkoutListItem[], imperial = false) =>
	buildWorkoutCards(testFormatters, {
		now,
		items,
		imperial,
		weekStart: 1,
		timeZone: TimeZone.make("UTC"),
		comparisons: [
			{ id: "prior", volume: 800, startedAt: "2026-10-07T17:00:00.000Z" },
			{ volume: 0, id: "empty-prior", startedAt: "2026-10-03T17:00:00.000Z" },
		],
	});

describe("buildWorkoutCards", () => {
	it("compares with the workout it repeats, the template's previous session, or nothing", () => {
		const [repeated, fromTemplate, firstTemplate, empty] = cards([
			workout({ repeatedFromId: "prior" }),
			workout({ template, previousTemplateWorkoutId: "prior" }),
			workout({ template }),
			workout(),
		]);
		const label = (card: typeof repeated) =>
			card === undefined ? undefined : comparisonLabel(testFitnessText, card.comparison);
		expect(repeated?.comparison).toMatchObject({ kind: "repeated", change: { percent: 25 } });
		expect(label(repeated)).toBe<unknown>("Repeated from Oct 7");
		expect(fromTemplate?.comparison).toMatchObject({ kind: "template", change: { percent: 25 } });
		expect(label(fromTemplate)).toBe<unknown>("Legs B · last Oct 7");
		expect(firstTemplate?.comparison).toMatchObject({
			kind: "template",
			change: { kind: "unavailable" },
		});
		expect(label(firstTemplate)).toBe<unknown>("Legs B · first session");
		expect(empty?.comparison).toEqual({ kind: "none" });
	});

	it("marks the change as new when the earlier workout has no volume", () => {
		expect(cards([workout({ repeatedFromId: "empty-prior" })])[0]?.comparison).toMatchObject({
			change: { kind: "new" },
		});
	});

	it("shows each exercise's best set in workout order and marks record exercises", () => {
		const [card] = cards([
			workout({
				setCount: 5,
				exerciseCount: 4,
				sets: [
					set("squat", 0, { reps: 5, oneRm: 116, weight: 100 }),
					set("squat", 0, {
						reps: 3,
						oneRm: 120,
						setOrder: 1,
						weight: 110,
						personalBests: ["weight"],
					}),
					set("press", 1, { reps: 10, weight: 200 }),
					set("lunge", 2, { reps: 12, weight: 20 }),
					set("curl", 3, { reps: 12, weight: 50 }),
				],
			}),
		]);
		expect(
			card?.top.map(({ best, ...line }) => ({
				...line,
				best: formatSetMain(
					testKernelText,
					testFormatters,
					testFitnessText,
					best.exerciseKind,
					best,
					false,
				),
			})),
		).toEqual([
			{ sets: 2, record: true, name: "squat", key: "0:squat", best: "110 kg × 3" },
			{ sets: 1, name: "press", record: false, key: "1:press", best: "200 kg × 10" },
			{ sets: 1, name: "lunge", record: false, key: "2:lunge", best: "20 kg × 12" },
		]);
		expect(card?.moreExercises).toBe(1);
	});

	it("labels timestamp time as elapsed when active duration is unknown", () => {
		const described = (card: undefined | ReturnType<typeof cards>[number]) =>
			card?.duration == null
				? undefined
				: describeDuration(testFormatters, testFitnessText, card.duration);
		expect(described(cards([workout({ activeDuration: null })])[0])).toEqual<unknown>({
			value: "1h 30m",
			label: "Elapsed",
		});
		expect(described(cards([workout()])[0])).toEqual<unknown>({ value: "1h", label: "Duration" });
	});

	it("shows volume in the display unit system", () => {
		const shown = (card: undefined | ReturnType<typeof cards>[number]) =>
			card === undefined ? undefined : cardVolume(testFormatters, testFitnessText, card);
		expect(shown(cards([workout({ volume: 14820 })])[0])).toBe<unknown>("14,820 kg × reps");
		expect(shown(cards([workout({ volume: 100 })], true)[0])).toBe<unknown>("220 lb × reps");
	});
});

describe("groupByWeek", () => {
	it("titles the current and previous weeks and attaches their totals", () => {
		const sections = groupByWeek(testKernelText, testFormatters, testFitnessText, {
			now,
			weekStart: 1,
			imperial: false,
			timeZone: TimeZone.make("UTC"),
			totals: [
				{
					workouts: 3,
					volume: 34700,
					personalBests: 1,
					timedWorkouts: 3,
					activeDuration: 16980,
					at: "2026-10-12T00:00:00.000Z",
				},
			],
			cards: cards([
				workout({ entityId: "a", startedAt: "2026-10-14T17:00:00.000Z" }),
				workout({ entityId: "b", startedAt: "2026-10-08T17:00:00.000Z" }),
				workout({ entityId: "c", startedAt: "2026-09-29T17:00:00.000Z" }),
			]),
		});
		expect(sections.map(({ title, range, totals }) => ({ title, range, totals }))).toEqual<unknown>(
			[
				{
					title: "This week",
					range: stringMatching(/^Oct 12\s–\s18$/u),
					totals: "3 workouts · 4h 43m active · 34.7K kg × reps · 1 personal best",
				},
				{ totals: null, title: "Last week", range: stringMatching(/^Oct 5\s–\s11$/u) },
				{ range: null, totals: null, title: stringMatching(/^Sep 28\s–\sOct 4$/u) },
			],
		);
	});
});

const totals = (volume: number, workouts: number) => ({
	volume,
	workouts,
	personalBests: 0,
	timedWorkouts: workouts,
	activeDuration: workouts * 3600,
});

const summary = (overrides: Partial<WorkoutSummary> = {}): WorkoutSummary => ({
	days: [],
	latestRecord: null,
	current: totals(1100, 4),
	previous: totals(1000, 4),
	...overrides,
});

const trained = (at: string) => ({ at, ...totals(500, 1) });

describe("buildHeatmap", () => {
	it("counts the streak through the last trained week and leaves future days empty", () => {
		const heatmap = buildHeatmap(
			testFormatters,
			summary({
				days: [
					trained("2026-09-30T00:00:00.000Z"),
					trained("2026-10-07T00:00:00.000Z"),
					trained("2026-10-14T00:00:00.000Z"),
				],
			}),
			new Date("2026-10-15T12:00:00.000Z"),
			{ weekStart: 1, timeZone: TimeZone.make("UTC") },
		);
		expect(heatmap.streak).toBe(3);
		expect(heatmap.weeks.at(-1)?.cells.map(({ level }) => level)).toEqual([
			0,
			0,
			1,
			0,
			null,
			null,
			null,
		]);
	});
});

const tiles = (overrides: Partial<WorkoutSummary> = {}) =>
	buildSummaryTiles(
		testKernelText,
		testFormatters,
		testFitnessText,
		summary(overrides),
		"1M",
		false,
		(delta) => metricDeltaDisplay(testKernelText, testFormat, delta),
	);

describe("buildSummaryTiles", () => {
	it("compares volume with the previous period", () => {
		expect(tiles()[2]).toEqual({
			tone: "success",
			label: "Volume",
			value: "1.1K kg × reps",
			detail: "↑ 10% vs previous 30 days",
		});
		expect(tiles({ previous: totals(0, 0) })[2]).toMatchObject({
			tone: "info",
			detail: "New vs previous 30 days",
		});
	});
});
