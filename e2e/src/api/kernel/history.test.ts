import { EventId } from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	exportAndDownloadBackup,
	restoreBackup,
} from "~/fixtures/kernel";
import { createBuiltinMediaLifecycleFixture } from "~/fixtures/plugins/media";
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
