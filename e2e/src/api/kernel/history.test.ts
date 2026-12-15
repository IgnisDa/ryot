import { EventId } from "@ryot-io/contract/schema/brands";
import { Effect, Schema } from "effect";
import { strToU8, zipSync } from "fflate";

import { createAuthenticatedClient } from "~/fixtures/kernel";
import { pollImportRunUntilTerminal } from "~/fixtures/kernel/imports";
import { uploadTemporaryFile } from "~/fixtures/kernel/uploads";
import { createBuiltinMediaLifecycleFixture } from "~/fixtures/plugins/media";
import { findMediaEntitySchema } from "~/fixtures/plugins/media/entity-schemas";
import { seedGlobalMovieWithCollection } from "~/fixtures/plugins/media/media";
import { requirePresent } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";

it.live("recognizes a corrected movie viewing across fresh Trakt history imports", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const { pluginId } = yield* findMediaEntitySchema(client, "movie");
		const { movie } = yield* seedGlobalMovieWithCollection(client, {
			movieName: "Arrival",
			collectionName: "Films",
			siblingName: "Second title",
		});
		const tmdb = Number(movie.externalId);
		const run = Effect.fn(function* (watchedAt: string) {
			const data = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))([
				{ id: 8421, watched_at: watchedAt, movie: { title: "Arrival", ids: { tmdb, trakt: 123 } } },
			]);
			const exportUploadToken = yield* uploadTemporaryFile(client, {
				fileName: "trakt.zip",
				contentType: "application/zip",
				body: zipSync({ "watched-history.json": strToU8(data) }),
			});
			const created = yield* client.call((c) =>
				c.imports.createRun({
					payload: {
						mode: "export",
						exportUploadToken,
						source: { slug: "trakt", owner: { pluginId, kind: "plugin" } },
					},
				}),
			);
			return yield* pollImportRunUntilTerminal(client, created.id);
		});
		const original = "2026-11-01T13:00:00.000Z";
		const corrected = "2026-11-04T13:00:00.000Z";
		const read = Effect.gen(function* () {
			return (yield* client.call((c) =>
				c.applications.history({ query: { search: "Arrival" } }),
			)).entries.filter((r) => r.source === "imported" && r.href === "/e/" + movie.id);
		});
		expect((yield* run(original)).status).toBe("completed");
		const first = requirePresent((yield* read)[0], "missing imported event");
		const eventId = EventId.make(first.key.slice("e:".length));
		yield* client.call((c) =>
			c.events.update({ params: { eventId }, payload: { occurredAt: corrected } }),
		);
		yield* Effect.all([run(original), run(original)], { concurrency: 2 });
		expect((yield* read).map((r) => [r.key, r.occurredAt])).toEqual([[first.key, corrected]]);
		yield* run("2026-11-03T13:00:00.000Z");
		expect((yield* read).map((r) => r.occurredAt)).toEqual([corrected]);
	}),
);

it.live("pages equal timestamps without dropping or repeating entries", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const movie = yield* createBuiltinMediaLifecycleFixture(client, { entitySchemaSlug: "movie" });
		const occurredAt = "2026-11-01T13:00:00.000Z";
		yield* client.call((c) =>
			c.events.create({
				payload: Array.from({ length: 32 }, (_, i) => ({
					occurredAt,
					entityId: movie.entityId,
					properties: { timeSpent: i + 1 },
					eventSchemaSlug: movie.completeEventSchemaSlug,
				})),
			}),
		);
		const first = yield* client.call((c) => c.applications.history({ query: {} }));
		const cursor = requirePresent(first.nextCursor, "missing cursor");
		const second = yield* client.call((c) => c.applications.history({ query: { cursor } }));
		const ids = [...first.entries, ...second.entries]
			.filter((r) => r.occurredAt === occurredAt)
			.map((r) => r.key);
		expect(ids).toHaveLength(32);
		expect(new Set(ids).size).toBe(32);
		expect(second.nextCursor).toBeNull();
	}),
);
