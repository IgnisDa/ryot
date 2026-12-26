import { DateTime, Effect } from "effect";

import { createAuthenticatedClient } from "~/fixtures/kernel";
import {
	asText,
	openLink,
	pageOf,
	previewPage,
	publishDraft,
	readMainLink,
	readShared,
	startPage,
} from "~/fixtures/kernel/publishing";
import {
	createExerciseEntityFixture,
	createWorkoutEntityFixture,
	createWorkoutTemplateEntityFixture,
} from "~/fixtures/plugins/fitness";
import { assertPresent } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";

it.live("shares workout counts for days in the owner's time zone and nothing about a workout", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient(undefined, "Asia/Kolkata");
		const now = yield* DateTime.now;
		for (let days = 0; days < 26; days++) {
			const end = DateTime.subtract(now, { days });
			yield* createWorkoutEntityFixture(client, {
				name: "Personal training",
				endedAt: DateTime.formatIso(end),
				startedAt: DateTime.formatIso(DateTime.subtract(end, { minutes: 35 })),
			});
		}
		const { numbers } = yield* client.call((api) => api.publishing.sources());
		const chart = numbers.find(({ query }) => query.query === "analytics-trend");
		assertPresent(chart, "Missing trend");
		expect(chart.arguments).toEqual({ metric: "workouts", range: "rolling-30" });
		const { query } = chart;
		const { page, content } = yield* publishDraft(
			client,
			pageOf([
				{
					query,
					id: "trend",
					kind: "numbers",
					keepUpdated: false,
					heading: "Workouts",
					arguments: chart.arguments,
				},
			]),
		);
		const { url } = yield* readMainLink(client, page);
		const copy = yield* readShared(yield* openLink(page, url));
		const [section] = copy.sections;
		assertPresent(section, "Missing section");
		expect(section).toMatchObject({
			next: null,
			kind: "series",
			heading: "Workouts",
			chart: { mark: "bar", grouping: "day" },
		});
		expect(section.items).toHaveLength(30);
		expect(section.items.map(({ values }) => values)).toEqual(
			content.sections.flatMap(({ items }) => items.map(({ values }) => values)),
		);
		const [day, count] = section.columns;
		assertPresent(day, "Missing day column");
		assertPresent(count, "Missing count column");
		const dayBefore = (days: number) =>
			DateTime.formatIsoDate(
				DateTime.makeZonedUnsafe(DateTime.subtract(now, { days, minutes: 35 }), {
					timeZone: "Asia/Kolkata",
				}),
			);
		const trained = section.items.filter(({ values }) => values[count.id] !== 0);
		expect(trained.map(({ values }) => values)).toEqual(
			Array.from({ length: 26 }, (_, index) => ({
				[count.id]: 1,
				[day.id]: dayBefore(25 - index),
			})),
		);
		expect(yield* asText(copy)).not.toContain("Personal training");
	}),
);

it.live("shares only the exercises of the chosen template", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const { exerciseId } = yield* createExerciseEntityFixture(client, { name: "Front squat" });
		const { workoutTemplateId } = yield* createWorkoutTemplateEntityFixture(client, {
			exerciseId,
			name: "Morning",
			comment: "Private notes",
		});
		yield* createWorkoutTemplateEntityFixture(client, { name: "Evening" });
		const draft = yield* startPage(client, { kind: "item", entityId: workoutTemplateId });
		expect(draft.title).toBe("Morning");
		const { content } = yield* previewPage(client, draft);
		const [section] = content.sections;
		assertPresent(section, "Missing section");
		const [exercises] = section.columns;
		assertPresent(exercises, "Missing exercises");
		expect(section.items.map(({ name, part }) => ({ name, part }))).toEqual([
			{ name: "Morning", part: undefined },
			{ part: exercises.id, name: "Front squat" },
		]);
		expect(yield* asText(content)).not.toContain("Private notes");
	}),
);
