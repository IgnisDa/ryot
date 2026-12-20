import { expect, it } from "bun:test";

import { objectContaining } from "@ryot-io/testing/matchers";

import { toWorkoutWriteItem } from "./workout";

it("links imported exercises to the fitness library without media membership", () => {
	const item = toWorkoutWriteItem({
		itemIndex: 0,
		endedAt: null,
		name: "Morning workout",
		sourceIdentifier: "workout-1",
		sourceLabel: "Morning workout",
		startedAt: "2026-01-01T08:00:00.000Z",
		exercises: [{ sets: [], name: "Bench Press", kind: "reps_and_weight" }],
	});

	expect(item.subjectEntityAlias).toBe("workout");
	expect(item.relationships).toEqual([
		{
			properties: {},
			propertiesMode: "merge",
			sourceAlias: "exercise-0",
			targetAlias: "fitness-library",
			relationshipSchemaSlug: "in-fitness-library",
			operationId: '["workout",0,"exercise-membership",0]',
		},
	]);
	expect(item.entities).toContainEqual({
		scope: "user",
		properties: {},
		existingOnly: true,
		name: "Fitness Library",
		alias: "fitness-library",
		entitySchemaSlug: "fitness-library",
		operationId: '["workout",0,"fitness-library"]',
		match: { properties: {}, name: "Fitness Library" },
	});
	expect(JSON.stringify(item)).not.toContain("in-media-library");
});

it.each([0, 3723])(
	"persists a recorded active duration of %s without changing timestamps",
	(activeDuration) => {
		const item = toWorkoutWriteItem({
			itemIndex: 0,
			exercises: [],
			activeDuration,
			name: "Recorded session",
			sourceLabel: "Recorded session",
			endedAt: "2026-01-01T10:00:00.000Z",
			sourceIdentifier: "recorded-session",
			startedAt: "2026-01-01T08:00:00.000Z",
		});
		expect(item.entities).toContainEqual<unknown>(
			objectContaining({
				alias: "workout",
				properties: {
					activeDuration,
					endedAt: "2026-01-01T10:00:00.000Z",
					startedAt: "2026-01-01T08:00:00.000Z",
				},
			}),
		);
	},
);

it("requests exact catalog resolution while preserving custom fallback data and aliases", () => {
	const item = toWorkoutWriteItem({
		itemIndex: 0,
		endedAt: null,
		name: "Morning workout",
		sourceIdentifier: "workout-1",
		sourceLabel: "Morning workout",
		startedAt: "2026-01-01T08:00:00.000Z",
		exercises: [
			{
				name: "Bench Press",
				kind: "reps_and_weight",
				sets: [{ reps: 5, weight: 100, setLot: "normal", note: "Felt strong" }],
			},
		],
	});

	expect(item.entities[0]).toEqual({
		scope: "user",
		name: "Bench Press",
		alias: "exercise-0",
		entitySchemaSlug: "exercise",
		operationId: '["workout",0,"exercise",0]',
		properties: { images: [], instructions: [], kind: "reps_and_weight" },
		match: {
			name: "Bench Press",
			nameNormalization: "slug",
			properties: { kind: "reps_and_weight" },
		},
		providerResolution: {
			value: "Bench Press",
			identifierType: "name",
			providerSlug: "exercise.free-exercise-db",
		},
	});
	expect(item.events[0]).toMatchObject({
		eventSchemaSlug: "workout-exercise",
		properties: {
			targets: [],
			equipment: [],
			occurrenceKey: 0,
			exerciseOrder: 0,
			exerciseKind: "reps_and_weight",
		},
	});
	expect(item.events[1]).toMatchObject({
		entityAlias: "exercise-0",
		sessionEntityAlias: "workout",
		properties: { reps: 5, weight: 100, note: "Felt strong" },
	});
	expect(item.events[1]?.occurredAt).toBe("2026-01-01T08:00:00.000Z");
	expect(item.events[1]?.properties).not.toHaveProperty("volume");
	expect(item.events[1]?.properties).not.toHaveProperty("confirmedAt");
	expect(item.events[1]?.properties).not.toHaveProperty("restTime");
	expect(item.events[1]?.properties).not.toHaveProperty("restTimerStartedAt");
});

it("propagates optional set timing to event properties and occurrence time", () => {
	const confirmedAt = "2026-01-01T08:05:00.000Z";
	const restTimerStartedAt = "2026-01-01T08:06:00.000Z";
	const item = toWorkoutWriteItem({
		itemIndex: 0,
		endedAt: null,
		name: "Morning workout",
		sourceIdentifier: "workout-1",
		sourceLabel: "Morning workout",
		startedAt: "2026-01-01T08:00:00.000Z",
		exercises: [
			{
				name: "Bench Press",
				kind: "reps_and_weight",
				sets: [
					{ reps: 5, weight: 100, confirmedAt, restTime: 90, setLot: "normal", restTimerStartedAt },
				],
			},
		],
	});

	expect(item.events[1]).toMatchObject({
		occurredAt: confirmedAt,
		properties: { confirmedAt, restTime: 90, restTimerStartedAt },
	});
});

it("writes metric measurements without derived statistics", () => {
	const item = toWorkoutWriteItem({
		name: "Run",
		itemIndex: 0,
		endedAt: null,
		sourceLabel: "Run",
		sourceIdentifier: "run-1",
		startedAt: "2026-01-01T08:00:00.000Z",
		exercises: [
			{
				name: "Run",
				kind: "distance_and_duration",
				sets: [{ distance: 1.5, duration: 900, setLot: "normal" }],
			},
		],
	});

	expect(item.events[1]?.properties).toMatchObject({
		distance: 1.5,
		duration: 900,
		exerciseKind: "distance_and_duration",
	});
	expect(item.events[1]?.properties).not.toHaveProperty("pace");
});

it("keeps repeated exercise positions distinct and omits anchors for empty positions", () => {
	const item = toWorkoutWriteItem({
		itemIndex: 7,
		endedAt: null,
		name: "Repeated exercise",
		sourceIdentifier: "repeated",
		sourceLabel: "Repeated exercise",
		startedAt: "2026-01-01T08:00:00.000Z",
		exercises: [
			{
				name: "Bench Press",
				kind: "reps_and_weight",
				sets: [{ reps: 5, weight: 100, setLot: "normal" }],
			},
			{ sets: [], name: "Bench Press", kind: "reps_and_weight" },
			{
				name: "Bench Press",
				kind: "reps_and_weight",
				sets: [{ reps: 3, weight: 110, setLot: "normal" }],
			},
		],
	});
	expect(item.events).toMatchObject([
		{
			entityAlias: "exercise-0",
			sessionEntityAlias: "workout",
			eventSchemaSlug: "workout-exercise",
			operationId: '["workout",7,"occurrence",0]',
			properties: { occurrenceKey: 0, exerciseKind: "reps_and_weight" },
		},
		{
			entityAlias: "exercise-0",
			sessionEntityAlias: "workout",
			eventSchemaSlug: "workout-set",
			properties: { reps: 5, setOrder: 0, occurrenceKey: 0, exerciseKind: "reps_and_weight" },
		},
		{
			entityAlias: "exercise-2",
			sessionEntityAlias: "workout",
			eventSchemaSlug: "workout-exercise",
			operationId: '["workout",7,"occurrence",2]',
			properties: { occurrenceKey: 2, exerciseKind: "reps_and_weight" },
		},
		{
			entityAlias: "exercise-2",
			sessionEntityAlias: "workout",
			eventSchemaSlug: "workout-set",
			properties: { reps: 3, setOrder: 0, occurrenceKey: 2, exerciseKind: "reps_and_weight" },
		},
	]);
});

it("keeps workout operations distinct across batches and retains exercise and set order", () => {
	const workouts = Array.from({ length: 76 }, (_, index) => ({
		endedAt: null,
		itemIndex: index * 3,
		name: `Workout ${index}`,
		startedAt: "2026-01-01T08:00:00.000Z",
		sourceLabel: `Source row ${index * 3 + 1}`,
		sourceIdentifier: `source-workout-${index}`,
		exercises: [
			{
				name: "Bench Press",
				kind: "reps_and_weight" as const,
				sets: [
					{ reps: 5, weight: 100, setLot: "normal" as const },
					{ reps: 3, weight: 110, setLot: "normal" as const },
				],
			},
			{
				name: "Run",
				kind: "distance_and_duration" as const,
				sets: [{ distance: 5000, duration: 1200, setLot: "normal" as const }],
			},
		],
	}));
	const items = workouts.map(toWorkoutWriteItem);
	const operationIds = items.flatMap((item) =>
		[...item.entities, ...item.events, ...item.relationships].map((intent) => intent.operationId),
	);
	expect(new Set(operationIds).size).toBe(operationIds.length);
	for (const size of [25, 50]) {
		const repartitioned = [];
		for (let start = 0; start < workouts.length; start += size) {
			repartitioned.push(...workouts.slice(start, start + size).map(toWorkoutWriteItem));
		}
		expect(repartitioned).toEqual(items);
	}
	expect(items[50]).toMatchObject({
		itemIndex: 150,
		recordId: '["workout",150]',
		sourceLabel: "Source row 151",
		sourceIdentifier: "source-workout-50",
		events: [
			{ properties: { occurrenceKey: 0 }, eventSchemaSlug: "workout-exercise" },
			{ properties: { reps: 5, setOrder: 0, weight: 100, occurrenceKey: 0 } },
			{ properties: { reps: 3, setOrder: 1, weight: 110, occurrenceKey: 0 } },
			{ properties: { occurrenceKey: 1 }, eventSchemaSlug: "workout-exercise" },
			{ properties: { setOrder: 0, distance: 5000, duration: 1200, occurrenceKey: 1 } },
		],
	});
	expect(
		items
			.flatMap((item) => item.entities.filter((entity) => entity.outcome))
			.map((entity) => entity.outcome),
	).toEqual(Array.from({ length: 76 }, () => ({ unit: "workouts", recordKind: "workouts" })));
});
