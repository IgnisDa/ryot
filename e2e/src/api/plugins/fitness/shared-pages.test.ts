import { DateTime, Effect } from "effect";

import { createAuthenticatedClient, createCollection, getApiClient } from "~/fixtures/kernel";
import {
	createExerciseEntityFixture,
	createWorkoutEntityFixture,
	createWorkoutTemplateEntityFixture,
} from "~/fixtures/plugins/fitness";
import { assertPresent } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";

it.live("publishes only periods and workout counts from a declared trend", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient(undefined, "Asia/Kolkata");
		const now = yield* DateTime.now;
		yield* createWorkoutEntityFixture(client, {
			name: "Personal training",
			endedAt: DateTime.formatIso(now),
			startedAt: DateTime.formatIso(DateTime.subtract(now, { minutes: 35 })),
		});
		for (let days = 1; days < 26; days++) {
			const end = DateTime.subtract(now, { days });
			yield* createWorkoutEntityFixture(client, {
				endedAt: DateTime.formatIso(end),
				startedAt: DateTime.formatIso(DateTime.subtract(end, { minutes: 35 })),
			});
		}
		const main = yield* createCollection(client, { name: "Training" });
		const options = yield* client.call((api) => api.publishing.dataset());
		const chart = options.find((option) => option.dataset.query === "analytics-trend");
		assertPresent(chart, "Missing trend");
		const preview = yield* client.call((api) =>
			api.publishing.prepare({
				payload: {
					images: false,
					details: false,
					source: { id: main.id, kind: "item" },
					sections: [
						{
							images: false,
							details: false,
							plot: chart.plot,
							heading: "Workouts",
							dataset: chart.dataset,
						},
					],
				},
			}),
		);
		const { url } = yield* client.call((api) =>
			api.publishing.publish({ payload: { preparation: preview.preparation } }),
		);
		const [page] = yield* client.call((api) => api.publishing.pages());
		assertPresent(page, "Missing page");
		const visitor = getApiClient();
		const grant = yield* visitor.call((api) =>
			api.visitors.exchange({ payload: { page: page.page, token: new URL(url).hash.slice(1) } }),
		);
		const copy = yield* visitor.call((api) => api.visitors.read({ payload: grant }));
		expect(copy.sections).toEqual([
			{ heading: "Workouts", plot: { marks: ["bars"], emphasis: "peak" } },
		]);
		const points = copy.items.filter((row) => row.section === 1);
		expect(points).toHaveLength(26);
		expect(copy.nextCursor).toBeNull();
		const [point] = points;
		assertPresent(point, "Missing workout count");
		expect(point).toEqual({
			value: 1,
			section: 1,
			image: null,
			detail: null,
			key: point.key,
			format: "daily",
			name: point.name,
		});
		const updated = yield* client.call((api) =>
			api.publishing.review({ payload: { section: 1, page: page.page } }),
		);
		expect(updated.content.items.map((row) => row.name)).toEqual(copy.items.map((row) => row.name));
		expect(updated.content.items[0]?.key).toBe(copy.items[0]?.key);
		expect(point.name).toBe(
			DateTime.formatIsoDate(
				DateTime.makeZonedUnsafe(DateTime.subtract(now, { days: 25, minutes: 35 }), {
					timeZone: "Asia/Kolkata",
				}),
			),
		);
	}),
);

it.live("resolves only the exercises referenced by the chosen template", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const { exerciseId } = yield* createExerciseEntityFixture(client, { name: "Front squat" });
		yield* createWorkoutTemplateEntityFixture(client, {
			exerciseId,
			name: "Morning",
			comment: "Private notes",
		});
		yield* createWorkoutTemplateEntityFixture(client, { name: "Evening" });
		const main = yield* createCollection(client);
		const options = yield* client.call((api) => api.publishing.dataset());
		const option = options.find((item) => item.dataset.query === "share-template");
		assertPresent(option, "Missing template source");
		const { dataset } = option;
		const records = yield* client.call((api) => api.publishing.records({ payload: dataset }));
		const choice = records.find((item) => item.name === "Morning");
		assertPresent(choice, "Missing template");
		const prepare = (id: string) =>
			client.call((api) =>
				api.publishing.prepare({
					payload: {
						images: false,
						details: false,
						title: "Weekly plan",
						source: { id: main.id, kind: "page" },
						sections: [
							{
								dataset,
								images: false,
								details: false,
								heading: "Morning",
								record: { id, text: false, percent: false },
							},
						],
					},
				}),
			);
		expect(yield* Effect.isFailure(prepare(exerciseId))).toBe(true);
		const preview = yield* prepare(choice.id);
		const [item] = preview.content.items;
		assertPresent(item, "Missing exercise");
		expect(preview.content.items).toEqual([
			{
				section: 1,
				image: null,
				detail: null,
				key: item.key,
				format: "sequence",
				name: "Front squat",
			},
		]);
	}),
);
