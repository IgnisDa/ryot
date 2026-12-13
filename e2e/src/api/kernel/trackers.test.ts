import type { TrackerWrite } from "@ryot-io/contract/modules/applications/trackers";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	exportAndDownloadBackup,
	restoreBackup,
} from "~/fixtures/kernel";
import { diary } from "~/fixtures/kernel/trackers";
import { assertCompleted, assertTaggedError } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

it.live("isolates private visits, looks back before each occurrence and restores their order", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const other = yield* createAuthenticatedClient();
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const create = yield* apps.previewTracker({
			payload: { design: diary, retired: false, expectedRevision: 0 },
		});
		const applied = yield* apps.applyTracker({ payload: create });
		expect(yield* apps.applyTracker({ payload: create })).toEqual(applied);
		expect((yield* apps.arrangement()).active).toContain("t:meals");
		const write = Effect.fn(function* (change: typeof TrackerWrite.Type.change) {
			const payload = {
				change,
				trackerId: diary.id,
				expectedRevision: 1,
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
			};
			const saved = yield* apps.writeTracker({ payload });
			expect(yield* apps.writeTracker({ payload })).toEqual(saved);
		});
		for (const id of ["a", "b"]) {
			yield* write({ id, revision: 0, kind: "item", name: "Corner Cafe" });
		}
		const occurredAt = "2026-05-01T12:00:00.000Z";
		const query = { itemId: "a", before: occurredAt, trackerId: diary.id };
		const visit = { occurredAt, itemId: "a", revision: 0, kind: "entry" } as const;
		yield* write({ ...visit, id: "soup", answers: { order: "Soup", return: false } });
		yield* write({ ...visit, id: "rice", answers: { return: true, order: "Rice" } });
		expect((yield* apps.trackerPage({ query })).previous?.id).toBe("rice");
		expect(
			(yield* apps.trackerPage({ query: { ...query, entryId: "rice" } })).previous?.answers,
		).toEqual({ order: "Soup", return: false });
		expect((yield* apps.trackerPage({ query: { ...query, entryId: "soup" } })).previous).toBeNull();
		expect(
			(yield* apps.trackerPage({ query: { ...query, before: "2025-01-01T00:00:00.000Z" } }))
				.previous,
		).toBeNull();
		expect(yield* other.client.call((api) => api.applications.trackers())).toEqual([]);
		assertTaggedError(
			yield* Effect.flip(other.client.call((api) => api.applications.trackerPage({ query }))),
			"ApplicationActionUnavailable",
		);
		yield* write({
			...visit,
			id: "soup",
			revision: 1,
			answers: { return: false, order: "Tomato soup" },
		});
		yield* write({ id: "a", into: "b", revision: 1, kind: "merge", intoRevision: 1 });
		const revise = yield* apps.previewTracker({
			payload: { retired: false, expectedRevision: 1, design: { ...diary, hintFieldId: null } },
		});
		yield* apps.applyTracker({ payload: revise });
		const before = yield* apps.trackerPage({ query: { ...query, itemId: "b" } });
		expect(before.previous).toBeNull();
		expect(before.entries.map((row) => row.answers)).toEqual([
			{ return: true, order: "Rice" },
			{ return: false, order: "Tomato soup" },
		]);
		const queryAccess = { entryId: "soup" };
		const access = yield* apps.trackerAccess({ query: queryAccess });
		yield* apps.setTrackerAccess({
			payload: {
				...queryAccess,
				revision: access.revision,
				grant: { keyId: null, fieldIds: ["order"] },
			},
		});
		const backup = yield* exportAndDownloadBackup(client);
		const restored = yield* restoreBackup(other.client, backup.bytes);
		assertCompleted(restored.run, "private tracker restore");
		expect(
			(yield* other.client.call((api) => api.applications.trackerAccess({ query: queryAccess })))
				.grant,
		).toBeNull();
		expect(
			yield* other.client.call((api) =>
				api.applications.trackerPage({ query: { ...query, itemId: "b" } }),
			),
		).toEqual(before);
	}),
);
