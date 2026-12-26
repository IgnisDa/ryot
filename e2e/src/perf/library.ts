import { mediaReviewCreateContract } from "@ryot-io/media-plugin/contracts/operation-contracts";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { invokeOperation } from "~/fixtures/kernel/operations";
import { createExerciseEntityFixture, seedExerciseWorkout } from "~/fixtures/plugins/fitness";
import {
	createBuiltinMediaLifecycleFixture,
	logMediaActivity,
	seedShow,
} from "~/fixtures/plugins/media";
import { nowIso } from "~/support/time";

export const seedBenchmarkLibrary = Effect.gen(function* () {
	const { client } = yield* createAuthenticatedClient();
	for (const size of [1, 75]) {
		const show = yield* seedShow(client, {
			properties: { productionStatus: "Ended" },
			seasons: [
				{
					seasonNumber: 1,
					episodes: Array.from({ length: size }, (_, index) => ({
						episodeNumber: index + 1,
						publishDate: "2020-01-01",
					})),
				},
			],
		});
		yield* logMediaActivity(client, {
			submittedAt: nowIso(),
			submissionId: yield* randomUuid,
			entry: {
				kind: "episodes",
				parentEntityId: show.show.id,
				episodeEntityIds: show.episodes.map((episode) => episode.id),
				when: { kind: "time", finishedOn: "2026-01-01T12:00:00.000Z" },
			},
		});
		const movie = yield* createBuiltinMediaLifecycleFixture(client, { entitySchemaSlug: "movie" });
		for (const entityId of [movie.entityId, show.show.id]) {
			yield* invokeOperation(
				client,
				mediaReviewCreateContract,
				{ entityId, rating: 80, text: null, isSpoiler: false },
				{ idempotencyKey: yield* randomUuid },
			);
		}
		const { exerciseId } = yield* createExerciseEntityFixture(client, { name: `Exercise ${size}` });
		const date = size === 1 ? "2026-01-01" : "2026-01-02";
		const occurredAt = date + "T10:05:00.000Z";
		yield* seedExerciseWorkout(client, {
			exerciseId,
			name: `Workout ${size}`,
			endedAt: date + "T11:00:00.000Z",
			startedAt: date + "T10:00:00.000Z",
			sets: Array.from({ length: size === 1 ? 1 : 20 }, () => ({
				occurredAt,
				properties: { reps: 10, weight: 50, confirmedAt: occurredAt },
			})),
		});
		yield* client.call((c) =>
			c.events.create({
				payload: [
					{
						properties: {},
						entityId: movie.entityId,
						eventSchemaSlug: movie.completeEventSchemaSlug,
					},
				],
			}),
		);
	}
	for (const entitySchemaSlug of ["music", "book", "anime", "audiobook", "video-game"]) {
		const { entityId, completeEventSchemaSlug } = yield* createBuiltinMediaLifecycleFixture(
			client,
			{ entitySchemaSlug },
		);
		yield* client.call((c) =>
			c.events.create({
				payload: Array.from({ length: entitySchemaSlug === "music" ? 10 : 1 }, () => ({
					entityId,
					properties: {},
					eventSchemaSlug: completeEventSchemaSlug,
				})),
			}),
		);
	}
});
