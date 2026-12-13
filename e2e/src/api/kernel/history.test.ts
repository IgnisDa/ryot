import { EntityId, EventId } from "@ryot-io/contract/schema/brands";
import { Effect, Schema } from "effect";
import { strToU8, zipSync } from "fflate";

import {
	createAuthenticatedClient,
	exportAndDownloadBackup,
	restoreBackup,
} from "~/fixtures/kernel";
import { mergeEntityUserData } from "~/fixtures/kernel/entity-user-data";
import { pollImportRunUntilTerminal } from "~/fixtures/kernel/imports";
import { uploadTemporaryFile } from "~/fixtures/kernel/uploads";
import { createBuiltinMediaLifecycleFixture } from "~/fixtures/plugins/media";
import { findMediaEntitySchema } from "~/fixtures/plugins/media/entity-schemas";
import { seedGlobalMovieWithCollection } from "~/fixtures/plugins/media/media";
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
		const question = {
			group: "entry",
			source: "ryot/media:movie:complete",
			filter: { op: "equals", value: "friend", field: "company" },
		} as const;
		expect(yield* apps.runQuestion({ payload: { question } })).toMatchObject({
			total: 1,
			complete: true,
			rows: [{ evidence: [{ key: "e:" + a.target.id }] }],
		});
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
		const item = requirePresent(changed.entries[0]?.item, "missing item");
		yield* apps.updateNotes({
			payload: { ...item, answers, fields: [{ ...fields[0], name: "Recommended by" }] },
		});
		const target = yield* createBuiltinMediaLifecycleFixture(client, { entitySchemaSlug: "movie" });
		yield* mergeEntityUserData(client, {
			mergeFrom: EntityId.make(movie.entityId),
			mergeInto: EntityId.make(target.entityId),
		});
		const merged = yield* apps.history({ query: { key: "e:" + eventId } });
		expect(merged.entries[0]?.item?.target.id).toBe(target.entityId);
		expect(merged.entries[0]?.item?.answers).toEqual(answers);
		expect(merged.entries[0]?.event?.answers).toEqual(answers);
		const backup = yield* exportAndDownloadBackup(client);
		const restored = yield* restoreBackup(other.client, backup.bytes);
		assertCompleted(restored.run, "restore history");
		const matches = yield* other.client.call((api) =>
			api.applications.history({ query: { search: "Maya" } }),
		);
		expect(matches.entries.filter((r) => r.event?.answers["company"] === "friend")).toHaveLength(1);
		const annotated = requirePresent(
			matches.entries.find((r) => r.event?.answers["company"] === "friend"),
			"missing restored viewing",
		);
		expect(annotated.event?.target.id).not.toBe(a.target.id);
		expect(annotated.event?.nextDate).toBe("2026-11-18");
		expect(annotated.event?.answers).toEqual(answers);
		const restoredEvent = requirePresent(annotated.event, "no viewing");
		const hidden = yield* other.client.call((c) =>
			c.applications.updateNotes({
				payload: { ...restoredEvent, fields: [{ ...fields[0], retired: true }] },
			}),
		);
		expect(hidden.nextDate).toBe("2026-11-18");
		expect(hidden.answers).toEqual(answers);
		yield* client.call((c) => c.events.delete({ params: { eventId } }));
		const detached = requirePresent(
			(yield* apps.history({ query: { source: "detached" } })).entries[0],
			"missing detached note",
		);
		expect(detached.details[0]?.value).toBe("Maya");
		expect(
			(yield* apps.history({ query: { source: "recorded" } })).entries.find(
				(r) => r.occurredAt === occurredAt,
			)?.event?.nextDate,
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
				c.applications.history({ query: { source: "imported" } }),
			)).entries.filter((r) => r.item?.target.id === movie.id);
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

for (const scenario of ["older", "newer", "conflicting"]) {
	it.live(
		scenario === "conflicting"
			? "rejects conflicting answers without moving either history"
			: `restores merged item answers with ${scenario} source definition`,
		() =>
			Effect.gen(function* () {
				const { client } = yield* createAuthenticatedClient();
				const apps = yield* client.call((api) => Effect.succeed(api.applications));
				const movies = yield* Effect.forEach([1, 2], () =>
					createBuiltinMediaLifecycleFixture(client, { entitySchemaSlug: "movie" }),
				);
				const fields = ["Venue", "Recommendation"].map((name) => ({
					name,
					id: name,
					options: [],
					maximum: null,
					retired: false,
					kind: "text" as const,
				}));
				for (const [index, movie] of movies.entries()) {
					yield* client.call((c) =>
						c.events.create({
							payload: [
								{
									entityId: movie.entityId,
									properties: { timeSpent: 90 },
									occurredAt: "2026-11-01T13:00:00.000Z",
									eventSchemaSlug: movie.completeEventSchemaSlug,
								},
							],
						}),
					);
					const item = requirePresent(
						(yield* apps.history({ query: {} })).entries.find(
							(r) => r.item?.target.id === movie.entityId,
						)?.item,
						"no movie",
					);
					yield* apps.updateNotes({
						payload: {
							...item,
							fields: fields.slice(0, index + 1),
							answers:
								scenario === "conflicting"
									? { Venue: "Seat " + String(index) }
									: { [requirePresent(fields[index], "field").id]: "Saved" },
						},
					});
				}
				const [source, target] = scenario === "newer" ? movies.toReversed() : movies;
				const merge = mergeEntityUserData(client, {
					mergeFrom: EntityId.make(requirePresent(source, "source").entityId),
					mergeInto: EntityId.make(requirePresent(target, "target").entityId),
				});
				if (scenario === "conflicting") {
					const failure = yield* Effect.flip(merge);
					assertTaggedError(failure, "EntityUserDataBadRequest");
					expect(failure.reason.code).toBe("state-conflict");
					const after = yield* apps.history({ query: { search: "Seat" } });
					for (const [index, movie] of movies.entries()) {
						expect(
							after.entries.find((row) => row.item?.target.id === movie.entityId)?.item?.answers[
								"Venue"
							],
						).toBe("Seat " + String(index));
					}
					return;
				}
				yield* merge;
				const backup = yield* exportAndDownloadBackup(client);
				const other = yield* createAuthenticatedClient();
				assertCompleted((yield* restoreBackup(other.client, backup.bytes)).run, "merged answers");
				const restored = yield* other.client.call((c) =>
					c.applications.history({ query: { search: "Saved" } }),
				);
				const notes = requirePresent(restored.entries[0]?.item, "no restored answer");
				expect(notes.fields).toEqual(fields);
				expect(notes.answers).toEqual({ Venue: "Saved", Recommendation: "Saved" });
				yield* other.client.call((c) =>
					c.applications.updateNotes({
						payload: { ...notes, answers: { ...notes.answers, Venue: "Changed" } },
					}),
				);
			}),
	);
}

it.live("designs fields before the first movie and keeps answers when the question changes", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const { key } = requirePresent(
			(yield* apps.arrangement()).catalog.find((row) => row.slug === "all-movies"),
			"Movies",
		);
		const sets = yield* apps.trackerFields({ query: { key } });
		const item = requirePresent(
			sets.find((row) => row.kind === "item" && row.scope.endsWith(":movie")),
			"Movie fields",
		);
		const field = {
			options: [],
			id: "source",
			kind: "text",
			maximum: null,
			retired: false,
			name: "Recommended by",
		} as const;
		const payload = { key, revision: 0, fields: [field], scope: item.scope };
		assertTaggedError(
			yield* Effect.flip(apps.updateTrackerFields({ payload: { ...payload, scope: "other" } })),
			"ApplicationActionUnavailable",
		);
		yield* apps.updateTrackerFields({ payload });
		assertTaggedError(
			yield* Effect.flip(apps.updateTrackerFields({ payload })),
			"ApplicationConflict",
		);
		const movie = yield* createBuiltinMediaLifecycleFixture(client, { entitySchemaSlug: "movie" });
		yield* client.call((api) =>
			api.events.create({
				payload: [
					{
						entityId: movie.entityId,
						properties: { timeSpent: 90 },
						occurredAt: "2026-11-01T13:00:00.000Z",
						eventSchemaSlug: movie.completeEventSchemaSlug,
					},
				],
			}),
		);
		const read = Effect.fn(function* () {
			return requirePresent(
				(yield* apps.history({ query: {} })).entries.find(
					(row) => row.item?.target.id === movie.entityId,
				)?.item,
				"Movie",
			);
		});
		const notes = yield* read();
		expect(notes.fields).toEqual([field]);
		yield* apps.updateNotes({ payload: { ...notes, answers: { source: "Maya" } } });
		const current = yield* read();
		const fields = [{ ...field, retired: true, name: "Recommendation" }];
		yield* apps.updateTrackerFields({
			payload: { ...payload, fields, revision: current.revision },
		});
		const updated = yield* read();
		expect(updated.answers).toEqual({ source: "Maya" });
		expect(updated.fields).toEqual(fields);
	}),
);
