import { EventId } from "@ryot-io/contract/schema/brands";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect, Schema } from "effect";
import { strToU8, zipSync } from "fflate";

import {
	createAuthenticatedClient,
	exportAndDownloadBackup,
	restoreBackup,
} from "~/fixtures/kernel";
import { pollImportRunUntilTerminal } from "~/fixtures/kernel/imports";
import { uploadTemporaryFile } from "~/fixtures/kernel/uploads";
import { createBuiltinMediaLifecycleFixture } from "~/fixtures/plugins/media";
import { findMediaEntitySchema } from "~/fixtures/plugins/media/entity-schemas";
import { assertCompleted, assertTaggedError, requirePresent } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";

it.live("keeps a private companion on only one of two same-day viewings through restore", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const other = yield* createAuthenticatedClient();
		const movie = yield* createBuiltinMediaLifecycleFixture(client, { entitySchemaSlug: "movie" });
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const occurredAt = "2026-11-01T13:00:00.000Z";
		yield* client.call((c) =>
			c.events.create({
				payload: [90, 92].map((timeSpent) => ({
					occurredAt,
					entityId: movie.entityId,
					properties: { timeSpent },
					eventSchemaSlug: movie.completeEventSchemaSlug,
				})),
			}),
		);
		const result = yield* apps.history({ query: {} });
		const viewings = result.entries.filter(
			(row) => row.occurredAt === occurredAt && row.item?.target.id === movie.entityId,
		);
		expect(viewings).toHaveLength(2);
		const a = requirePresent(viewings[0]?.event, "missing viewing");
		const answers = { company: "friend" };
		const fields = [
			{
				id: "company",
				maximum: null,
				kind: "choice",
				retired: false,
				name: "Watched with",
				options: [{ id: "friend", name: "Maya", retired: false }],
			},
		] as const;
		const payload = {
			...a,
			fields,
			answers,
			followUp: { days: 14, fieldId: "company", optionId: "friend" },
		};
		const saved = yield* apps.updateNotes({ payload });
		expect(saved.nextDate).toBe("2026-11-15");
		expect(saved.answers).toEqual(answers);
		assertTaggedError(yield* Effect.flip(apps.updateNotes({ payload })), "ApplicationConflict");
		assertTaggedError(
			yield* Effect.flip(other.client.call((api) => api.applications.updateNotes({ payload }))),
			"ApplicationActionUnavailable",
		);
		expect(
			(yield* apps.history({ query: { search: "Maya" } })).entries.map(
				(row) => row.event?.target.id,
			),
		).toEqual([a.target.id]);
		expect(
			(yield* other.client.call((api) => api.applications.history({ query: { search: "Maya" } })))
				.entries,
		).toEqual([]);
		const eventId = EventId.make(a.target.id);
		yield* client.call((c) =>
			c.events.update({ params: { eventId }, payload: { occurredAt: "2026-11-04T13:00:00.000Z" } }),
		);
		const changed = yield* apps.history({ query: { key: "e:" + eventId } });
		expect(changed.entries[0]?.event?.nextDate).toBe("2026-11-18");
		const backup = yield* exportAndDownloadBackup(client);
		const restored = yield* restoreBackup(other.client, backup.bytes);
		assertCompleted(restored.run, "restore history");
		const matches = yield* other.client.call((api) =>
			api.applications.history({ query: { search: "Maya" } }),
		);
		expect(matches.entries).toHaveLength(1);
		expect(matches.entries[0]?.event?.target.id).not.toBe(a.target.id);
		expect(matches.entries[0]?.event?.nextDate).toBe("2026-11-18");
		expect(matches.entries[0]?.event?.answers).toEqual(answers);
		yield* client.call((c) => c.events.delete({ params: { eventId } }));
		const detached = requirePresent(
			(yield* apps.history({ query: { source: "detached" } })).entries[0],
			"missing detached note",
		);
		expect(detached.details[0]?.value).toBe("Maya");
		expect(
			(yield* apps.history({ query: { source: "recorded" } })).entries[0]?.event?.nextDate,
		).toBeNull();
		const erase = {
			key: detached.key,
			revision: requirePresent(detached.detachedRevision, "missing revision"),
		};
		assertTaggedError(
			yield* Effect.flip(other.client.call((c) => c.applications.eraseNote({ payload: erase }))),
			"ApplicationConflict",
		);
		yield* apps.eraseNote({ payload: erase });
		expect((yield* apps.history({ query: { source: "detached" } })).entries).toEqual([]);
	}),
);

it.live("recognizes a corrected movie viewing across fresh Trakt history imports", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const { pluginId } = yield* findMediaEntitySchema(client, "movie");
		const tmdb = Number.parseInt((yield* randomUuid).slice(0, 7), 16);
		const movie = yield* createBuiltinMediaLifecycleFixture(client, {
			name: "Arrival",
			externalId: String(tmdb),
			entitySchemaSlug: "movie",
		});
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
				c.applications.history({ query: { source: "imported" } }),
			)).entries.filter((r) => r.item?.target.id === movie.entityId);
		});
		expect((yield* run(original)).status).toBe("completed");
		const first = requirePresent((yield* read)[0]?.event, "missing imported event");
		const eventId = EventId.make(first.target.id);
		yield* client.call((c) =>
			c.events.update({ params: { eventId }, payload: { occurredAt: corrected } }),
		);
		yield* Effect.all([run(original), run(original)], { concurrency: 2 });
		expect((yield* read).map((r) => [r.event?.target.id, r.occurredAt])).toEqual([
			[eventId, corrected],
		]);
		yield* run("2026-11-03T13:00:00.000Z");
		expect((yield* read).map((r) => r.occurredAt)).toEqual([corrected]);
	}),
);
