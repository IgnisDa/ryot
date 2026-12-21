import { describe, expect, it } from "bun:test";

import { testFormatters, testKernelText } from "@ryot-io/kernel-messages/testing";
import { EntityId, EntitySchemaSlug, TimeZone } from "@ryot-io/plugin-kit/schema";

import type { HomeTemplate } from "../../shared/home-recipes";
import type { WorkoutSummary } from "../../shared/workout-list-recipes";
import { testFitnessText } from "../../tests/client/test-text";
import type { ActiveEditorDraft } from "../exercise/active-draft";
import { buildMuscleTiles, buildTemplateCards, buildWeekProgress, draftBanner } from "./model";

const now = Date.parse("2026-10-21T12:00:00.000Z");

const totals = { volume: 0, workouts: 0, personalBests: 0, timedWorkouts: 0, activeDuration: 0 };
const day = (at: string, workouts: number) => ({ ...totals, at, workouts });

const summary: WorkoutSummary = {
	current: totals,
	previous: totals,
	latestRecord: null,
	days: [
		day("2026-10-19T00:00:00.000Z", 1),
		day("2026-10-12T00:00:00.000Z", 3),
		day("2026-10-05T00:00:00.000Z", 5),
		day("2026-09-28T00:00:00.000Z", 2),
		day("2026-09-21T00:00:00.000Z", 3),
	],
};

const template = (overrides: Partial<HomeTemplate>): HomeTemplate => ({
	name: "Template",
	exerciseCount: 2,
	lastWorkout: null,
	restriction: null,
	id: EntityId.make("t"),
	exerciseIds: ["squat", "press"],
	schemaSlug: EntitySchemaSlug.make("workout-template"),
	...overrides,
});

const draft = (mode: ActiveEditorDraft["mode"], unsaved = false): ActiveEditorDraft => ({
	mode,
	unsaved,
	name: "Push",
	totalSets: 28,
	exerciseIds: [],
	confirmedSets: 12,
	startedAt: "2026-10-21T11:26:00.000Z",
});

describe("buildWeekProgress", () => {
	const week = buildWeekProgress(testFormatters, testFitnessText, {
		now,
		summary,
		goal: 3,
		calendar: { weekStart: 1, timeZone: TimeZone.make("UTC") },
	});

	it("marks trained days and labels today within the current local week", () => {
		expect(week.days.map(({ label }) => label)).toEqual([
			"Mon",
			"Tue",
			"Today",
			"Thu",
			"Fri",
			"Sat",
			"Sun",
		]);
		expect(week.days.map(({ trained }) => trained)).toEqual([
			true,
			false,
			false,
			false,
			false,
			false,
			false,
		]);
		expect(week.done).toBe(1);
	});

	it("counts completed weeks that met the goal and keeps the all-workouts streak", () => {
		expect(week.recent).toHaveLength(8);
		expect(week.recent.slice(-4).map(({ count }) => count)).toEqual([3, 2, 5, 3]);
		expect(week.goalMet).toBe(3);
		expect(week.streak).toBe(5);
		expect(week.peak).toBe(5);
	});
});

describe("buildMuscleTiles", () => {
	it("keeps equal-name tiles distinct and describes stabilizer-only recent activity", () => {
		expect(
			buildMuscleTiles(
				testFitnessText,
				[
					{ id: "shared", name: "Chest", weeklySets: 1, lastTrainedAt: "2026-10-14T08:00:00.000Z" },
					{
						id: "private",
						name: "Chest",
						weeklySets: 0,
						lastTrainedAt: "2026-10-21T08:00:00.000Z",
					},
				],
				now,
				TimeZone.make("UTC"),
			),
		).toEqual<unknown>([
			{ days: "7d", id: "shared", name: "Chest", band: "stale", sets: "1 set" },
			{ days: "0d", id: "private", name: "Chest", band: "recent", sets: "No sets this week" },
		]);
	});

	it("uses local calendar dates and treats invalid dates as never trained", () => {
		expect(
			buildMuscleTiles(
				testFitnessText,
				[
					{ id: "local", name: "Local", weeklySets: 1, lastTrainedAt: "2026-10-21T00:30:00.000Z" },
					{ id: "invalid", weeklySets: 0, name: "Invalid", lastTrainedAt: "invalid" },
				],
				now,
				TimeZone.make("America/Los_Angeles"),
			),
		).toEqual<unknown>([
			{ days: "1d", id: "local", name: "Local", sets: "1 set", band: "recent" },
			{ band: "cold", id: "invalid", days: "Never", name: "Invalid", sets: "No sets this week" },
		]);
	});
});

describe("buildTemplateCards", () => {
	it("keeps the recipe order and describes last session, duration and muscles", () => {
		const cards = buildTemplateCards(testKernelText, testFormatters, testFitnessText, {
			now,
			timeZone: TimeZone.make("UTC"),
			templates: [
				template({ name: "Never done", id: EntityId.make("never") }),
				template({
					name: "Legs",
					id: EntityId.make("legs"),
					lastWorkout: {
						endedAt: null,
						activeDuration: 4860,
						startedAt: "2026-10-15T09:00:00.000Z",
					},
				}),
			],
			targets: [
				{
					id: "squat",
					targets: [
						{ role: "primary", id: "quadriceps", name: "Quadriceps" },
						{ id: "glutes", name: "Glutes", role: "secondary" },
						{ id: "core", name: "Core", role: "stabilizer" },
					],
				},
				{ id: "press", targets: [{ role: null, id: "shoulders", name: "Shoulders" }] },
			],
		});
		expect(cards.map(({ id }) => id)).toEqual<unknown>(["never", "legs"]);
		expect(cards[0]).toMatchObject({ last: "Never done", meta: "2 exercises" });
		expect(cards[1]).toMatchObject({
			moreMuscles: 0,
			last: "Last done 6 days ago",
			meta: "2 exercises · last took 1h 21m",
			muscles: ["Quadriceps", "Shoulders", "Glutes"],
		});
	});
});

describe("draftBanner", () => {
	it("shows a finished draft that is still waiting to save instead of an elapsed session", () => {
		expect(
			draftBanner(
				testKernelText,
				testFormatters,
				testFitnessText,
				draft({ kind: "live" }, true),
				now,
				TimeZone.make("UTC"),
			),
		).toEqual<unknown>({
			resumeLabel: "Open",
			title: "Waiting to save",
			detail: "12 of 28 sets confirmed",
		});
	});
});
